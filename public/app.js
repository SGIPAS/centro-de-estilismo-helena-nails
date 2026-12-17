const VAPID_PUBLIC_KEY =
  'BGjDIWk84B3XzI5MGUQl5N1-xd7pBBPWMZ3DBCur1zhWT2vgECwdnzxDbRBUpboIFmPw6fukYAJas7EP9Icpl5s';

let currentUser = null;
let servicesCache = [];

document.addEventListener('DOMContentLoaded', () => {
  const savedUser = localStorage.getItem('helena_user');
  if (savedUser) {
    try {
      currentUser = JSON.parse(savedUser);
      showLoggedIn();
      loadMyAppointments();
    } catch (e) {
      localStorage.removeItem('helena_user');
    }
  }

  const dateInput = document.getElementById('booking-date');
  if (dateInput) {
    dateInput.min = new Date().toISOString().split('T')[0];
  }

  loadServices();
});

async function login() {
  const input = document.getElementById('name-input');
  const name = input.value.trim();
  if (!name) return alert('Escribe tu nombre');

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, isAdmin: false })
    });
    const data = await res.json();
    if (!res.ok || data.error) return alert(data.error || 'No se pudo iniciar sesión');

    currentUser = data;
    localStorage.setItem('helena_user', JSON.stringify(currentUser));
    showLoggedIn();
    loadMyAppointments();
    subscribeToPush();
  } catch (err) {
    alert('Error de conexión al iniciar sesión.');
    console.error(err);
  }
}

function logout() {
  localStorage.removeItem('helena_user');
  currentUser = null;
  document.getElementById('user-area').classList.add('hidden');
  document.getElementById('login-area').classList.remove('hidden');
  document.getElementById('my-appointments').classList.add('hidden');
}

function showLoggedIn() {
  document.getElementById('login-area').classList.add('hidden');
  document.getElementById('user-area').classList.remove('hidden');
  document.getElementById('welcome-text').textContent = `Hola, ${currentUser.name}`;
  document.getElementById('my-appointments').classList.remove('hidden');
}

async function loadServices() {
  const container = document.getElementById('services-container');
  container.innerHTML = '<p style="color: var(--muted); text-align:center; grid-column:1/-1;">Cargando servicios...</p>';

  try {
    const res = await fetch('/api/services');
    const text = await res.text();
    let services;
    try {
      services = JSON.parse(text);
    } catch {
      throw new Error(`Respuesta inválida del servidor (${res.status}): ${text.slice(0, 120)}`);
    }

    if (!res.ok) {
      throw new Error(services.error || `Error ${res.status}`);
    }

    if (!Array.isArray(services) || services.length === 0) {
      container.innerHTML =
        '<p style="color: var(--muted); text-align:center; grid-column:1/-1;">Aún no hay servicios disponibles. Configúralos desde el panel admin.</p>';
      return;
    }

    servicesCache = services;

    container.innerHTML = services
      .map(
        (s) => `
      <article class="product-card">
        <span class="category">${s.category || 'servicio'}</span>
        <h3>${s.name}</h3>
        <p class="price">$${Number(s.price).toFixed(2)}</p>
        <p class="duration">Duración: ${s.duration_minutes} min</p>
        <button onclick="openBooking(${s.id})">Reservar cita</button>
      </article>`
      )
      .join('');
  } catch (err) {
    console.error('Error cargando servicios:', err);
    container.innerHTML = `
      <div style="grid-column:1/-1; text-align:center; color:var(--muted); border:1px solid var(--gold-line); padding:1.5rem; border-radius:10px;">
        <p style="color:#e06c60; margin-bottom:.5rem;">No se pudieron cargar los servicios.</p>
        <p style="font-size:.78rem; word-break:break-word;">${err.message}</p>
        <button onclick="loadServices()" style="margin-top:1rem;">Reintentar</button>
      </div>
    `;
  }
}

function openBooking(id) {
  if (!currentUser) return alert('Debes iniciar sesión primero');

  const service = servicesCache.find((s) => Number(s.id) === Number(id));
  if (!service) return alert('Servicio no encontrado');

  document.getElementById('modal-service-id').value = service.id;
  document.getElementById('modal-service-name').textContent = service.name;
  document.getElementById('booking-modal').classList.remove('hidden');
}

function closeBooking() {
  document.getElementById('booking-modal').classList.add('hidden');
}

async function confirmBooking() {
  const serviceId = document.getElementById('modal-service-id').value;
  const date = document.getElementById('booking-date').value;
  const time = document.getElementById('booking-time').value;
  const notes = document.getElementById('booking-notes').value;

  if (!date || !time) return alert('Selecciona fecha y hora');

  try {
    const res = await fetch('/api/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: currentUser.id,
        serviceId,
        date,
        time,
        notes
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) return alert(data.error || 'No se pudo agendar');

    alert('¡Cita agendada con éxito! El administrador la confirmará pronto.');
    closeBooking();
    loadMyAppointments();
  } catch (err) {
    alert('Error de conexión al agendar la cita.');
    console.error(err);
  }
}

function formatDate(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

function formatTime(value) {
  if (!value) return '';
  return String(value).slice(0, 5);
}

function fmtMoney(n) {
  return '$' + Number(n || 0).toFixed(2);
}

async function loadMyAppointments() {
  if (!currentUser) return;
  const container = document.getElementById('appointments-list');

  try {
    const res = await fetch(`/api/appointments?userId=${currentUser.id}`);
    const appts = await res.json();
    if (!res.ok) throw new Error(appts.error || 'Error cargando citas');

    if (!appts.length) {
      container.innerHTML =
        '<p style="color:var(--muted); text-align:center;">No tienes citas agendadas aún.</p>';
      return;
    }

    container.innerHTML = appts
      .map((a) => {
        const paymentStatus = a.payment_status || 'pendiente';
        const paymentMethod = a.payment_method || 'pago_movil';
        const status = a.status || 'pendiente';
        const total = Number(a.total_amount ?? a.actual_amount ?? a.price ?? 0);
        const paid = Number(a.amount_paid || 0);
        const balance = Number(a.balance_due ?? Math.max(0, total - paid));

        return `
        <article class="order">
          <div class="order-header">
            <strong>${a.service_name}</strong>
            <span class="status ${status}">${status}</span>
          </div>
          <p>📅 ${formatDate(a.appointment_date)} · ⏰ ${formatTime(a.start_time)}</p>
          <p>Total: <strong>${fmtMoney(total)}</strong> · Abonado: <strong>${fmtMoney(paid)}</strong> · Saldo: <strong>${fmtMoney(balance)}</strong></p>
          <p>Pago: <strong>${paymentStatus.toUpperCase()}</strong> (${paymentMethod === 'efectivo' ? 'Efectivo' : 'Pago Móvil'})</p>

          ${
            paymentStatus === 'en_revision'
              ? `<p style="color:var(--gold-light);">⏳ Comprobante en revisión por el salón.</p>`
              : ''
          }

          ${
            balance > 0.01 && paymentStatus !== 'pagado'
              ? `
            <div class="payment-section">
              <h4>Opciones de pago</h4>
              ${
                paymentMethod === 'pago_movil'
                  ? `
                    <p style="font-size:.78rem; margin-bottom:.5rem;">Sube tu comprobante (imagen menor a 2MB):</p>
                    <input type="text" id="reference-${a.id}" placeholder="Referencia bancaria (últimos dígitos)">
                    <input type="file" id="capture-${a.id}" accept="image/*">
                    <button onclick="uploadPayment(${a.id})">Enviar comprobante</button>
                  `
                  : `
                    <button onclick="notifyCash(${a.id})">Avisar que pagaré en efectivo</button>
                  `
              }
            </div>`
              : ''
          }

          <a href="/api/appointments/${a.id}/ics" target="_blank" rel="noopener">
            <button class="btn-ghost" style="margin-top:.8rem;">📅 Añadir a mi calendario</button>
          </a>
        </article>`;
      })
      .join('');
  } catch (err) {
    console.error(err);
    container.innerHTML =
      '<p style="color:#e06c60; text-align:center;">No se pudieron cargar tus citas.</p>';
  }
}

async function uploadPayment(id) {
  const fileInput = document.getElementById(`capture-${id}`);
  const refInput = document.getElementById(`reference-${id}`);
  if (!fileInput || !fileInput.files.length) return alert('Selecciona una imagen');

  const file = fileInput.files[0];
  if (file.size > 2000000) {
    return alert('La imagen es muy grande. Usa una menor a 2MB');
  }

  const payment_reference = refInput ? refInput.value.trim() : '';

  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      const res = await fetch(`/api/appointments/${id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: e.target.result, payment_reference })
      });
      if (res.ok) {
        alert('Comprobante enviado. El administrador lo verificará pronto.');
        loadMyAppointments();
      } else {
        alert('Hubo un error al subir el comprobante.');
      }
    } catch (err) {
      alert('Error de conexión al subir el comprobante.');
      console.error(err);
    }
  };
  reader.readAsDataURL(file);
}

async function notifyCash(id) {
  if (!confirm('¿Confirmas que pagarás en efectivo al llegar al salón?')) return;
  await fetch(`/api/appointments/${id}/cash`, { method: 'POST' });
  alert('Aviso enviado al salón. Por favor, no olvides tu efectivo.');
  loadMyAppointments();
}

async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: currentUser ? currentUser.id : null, subscription })
    });
  } catch (err) {
    console.warn('Push no disponible:', err);
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
