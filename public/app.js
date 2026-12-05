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
    <div class="order">
      <div class="order-header">
        <strong>${a.service_name}</strong>
        <span class="status ${a.status}">${a.status}</span>
      </div>
      <p>📅 ${a.appointment_date.split('T')[0]} a las ⏰ ${a.start_time.substring(0, 5)}</p>
      <p>Precio: $${a.price.toFixed(2)}</p>
      <a href="/api/appointments/${a.id}/ics" target="_blank">
        <button style="background: #0984e3; margin-top: 10px;">📅 Añadir a mi Calendario</button>
      </a>
    </div>
  `).join('');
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
        applicationServerKey: urlBase64ToUint8Array('TU_VAPID_PUBLIC_KEY_AQUI') // Pega tu clave pública real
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
