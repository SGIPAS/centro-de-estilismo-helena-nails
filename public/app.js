// public/app.js
let currentUser = null;

document.addEventListener('DOMContentLoaded', () => {
  loadServices();
  const savedUser = localStorage.getItem('helena_user');
  if (savedUser) {
    currentUser = JSON.parse(savedUser);
    showLoggedIn();
    loadMyAppointments();
  }
  // Poner fecha mínima de hoy en el input
  document.getElementById('booking-date').min = new Date().toISOString().split('T')[0];
});

async function login() {
  const name = document.getElementById('name-input').value.trim();
  if (!name) return alert('Escribe tu nombre');
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, isAdmin: false })
  });
  currentUser = await res.json();
  localStorage.setItem('helena_user', JSON.stringify(currentUser));
  showLoggedIn();
  loadMyAppointments();
  subscribeToPush();
}

function showLoggedIn() {
  document.getElementById('login-area').classList.add('hidden');
  document.getElementById('user-area').classList.remove('hidden');
  document.getElementById('welcome-text').textContent = `Hola, ${currentUser.name}`;
  document.getElementById('my-appointments').classList.remove('hidden');
}

async function loadServices() {
  const res = await fetch('/api/services');
  const services = await res.json();
  const container = document.getElementById('services-container');
  
  if (!Array.isArray(services) || services.length === 0) {
    container.innerHTML = '<p>No hay servicios disponibles por ahora.</p>';
    return;
  }

  container.innerHTML = services.map(s => `
    <div class="product-card">
      <h3>${s.name}</h3>
      <p class="price">$${s.price.toFixed(2)}</p>
      <p class="stock">Duración: ${s.duration_minutes} min</p>
      <button onclick="openBooking(${s.id}, '${s.name}')">Reservar</button>
    </div>
  `).join('');
}

function openBooking(id, name) {
  if (!currentUser) return alert('Debes iniciar sesión primero');
  document.getElementById('modal-service-id').value = id;
  document.getElementById('modal-service-name').textContent = name;
  document.getElementById('booking-modal').classList.remove('hidden');
}

async function confirmBooking() {
  const serviceId = document.getElementById('modal-service-id').value;
  const date = document.getElementById('booking-date').value;
  const time = document.getElementById('booking-time').value;
  const notes = document.getElementById('booking-notes').value;

  if (!date || !time) return alert('Selecciona fecha y hora');

  const res = await fetch('/api/appointments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: currentUser.id, serviceId, date, time, notes })
  });
  
  const data = await res.json();
  if (data.error) return alert(data.error);
  
  alert('¡Cita agendada con éxito! El administrador la confirmará pronto.');
  document.getElementById('booking-modal').classList.add('hidden');
  loadMyAppointments();
}

async function loadMyAppointments() {
  if (!currentUser) return;
  const res = await fetch(`/api/appointments?userId=${currentUser.id}`);
  const appts = await res.json();
  const container = document.getElementById('appointments-list');

  if (appts.length === 0) {
    container.innerHTML = '<p>No tienes citas agendadas.</p>';
    return;
  }

  container.innerHTML = appts.map(a => `
    <div class="order" style="border-left: 4px solid ${a.payment_status === 'pagado' ? '#00b894' : '#fdcb6e'}">
      <div class="order-header">
        <strong>${a.service_name}</strong>
        <span class="status ${a.status}">${a.status}</span>
      </div>
      <p>📅 ${a.appointment_date.split('T')[0]} a las ⏰ ${a.start_time.substring(0, 5)}</p>
      <p>Precio: $${a.price.toFixed(2)}</p>
      <p>Pago: <strong>${a.payment_status.toUpperCase()}</strong> (${a.payment_method === 'efectivo' ? 'Efectivo' : 'Pago Móvil'})</p>
      
      ${a.payment_status === 'pendiente' ? `
        <div class="payment-section">
          <h4>Opciones de Pago</h4>
          ${a.payment_method === 'pago_movil' ? `
            <p>Sube tu comprobante:</p>
            <input type="file" id="capture-${a.id}" accept="image/*">
            <button onclick="uploadPayment(${a.id})">Enviar Comprobante</button>
          ` : `
            <button onclick="notifyCash(${a.id})" style="background: #0984e3;">Avisar que pagaré en efectivo</button>
          `}
        </div>
      ` : ''}
      <a href="/api/appointments/${a.id}/ics" target="_blank">
        <button style="background: #6c5ce7; margin-top: 10px;">📅 Añadir a mi Calendario</button>
      </a>
    </div>
  `).join('');
}

// Lógica para subir imagen convertida a Base64 con validación de peso
async function uploadPayment(id) {
  const fileInput = document.getElementById(`capture-${id}`);
  if (!fileInput.files.length) return alert('Selecciona una imagen');
  
  const file = fileInput.files[0];
  
  // Validar que no pese más de 2MB (2,000,000 bytes)
  if (file.size > 2000000) {
    return alert('La imagen es muy grande. Usa una menor a 2MB');
  }

  const reader = new FileReader();
  reader.onload = async function(e) {
    const base64String = e.target.result;
    const res = await fetch(`/api/appointments/${id}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: base64String })
    });
    if (res.ok) {
      alert('Comprobante enviado. El administrador lo verificará pronto.');
      loadMyAppointments();
    } else {
      alert('Hubo un error al subir el comprobante.');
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

// --- Push Notifications ---
async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array('BGjDIWk84B3XzI5MGUQl5N1-xd7pBBPWMZ3DBCur1zhWT2vgECwdnzxDbRBUpboIFmPw6fukYAJas7EP9Icpl5s') // ⚠️ PEGA TU CLAVE PÚBLICA AQUÍ
      });
    }
    await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: currentUser.id, subscription })
    });
  } catch (err) {
    console.warn('Push no disponible:', err);
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
