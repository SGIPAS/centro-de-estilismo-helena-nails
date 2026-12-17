// public/admin.js
document.addEventListener('DOMContentLoaded', async () => {
  try {
    const res = await fetch('/api/admin/status');
    if (!res.ok) throw new Error('Error en el servidor');
    
    const data = await res.json();
    if (data.configured) {
      document.getElementById('admin-login').classList.remove('hidden');
    } else {
      document.getElementById('admin-setup').classList.remove('hidden');
    }
  } catch (error) {
    alert('Error al conectar con la base de datos. Revisa que la URL de Supabase en Vercel esté correcta (sin corchetes).');
    console.error(error);
  }
});

async function setupAdmin() {
  const password = document.getElementById('setup-password').value;
  if (password.length < 4) return alert('Mínimo 4 caracteres');
  await fetch('/api/admin/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  alert('Contraseña creada. Inicia sesión.');
  location.reload();
}

async function adminLogin() {
  const password = document.getElementById('admin-password').value;
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password, isAdmin: true })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  
  document.getElementById('admin-login').classList.add('hidden');
  document.getElementById('admin-content').classList.remove('hidden');
  
  subscribeToPush(0);
  loadAdminData();
}

function logout() { location.reload(); }

async function loadAdminData() {
  const sRes = await fetch('/api/settings');
  const settings = await sRes.json();
  document.getElementById('opening_hour').value = settings.opening_hour;
  document.getElementById('closing_hour').value = settings.closing_hour;

  loadServicesAdmin();
  loadAppointmentsAdmin();
}

// --- Settings ---
document.getElementById('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const opening_hour = document.getElementById('opening_hour').value;
  const closing_hour = document.getElementById('closing_hour').value;
  await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opening_hour, closing_hour })
  });
  alert('Horario guardado');
});

// --- Servicios ---
async function loadServicesAdmin() {
  const res = await fetch('/api/services');
  const services = await res.json();
  const container = document.getElementById('services-admin');
  if(!Array.isArray(services)) {
    container.innerHTML = '<p>Error al cargar servicios.</p>';
    return;
  }
  container.innerHTML = services.map(s => `
    <div class="product-row">
      <span>${s.name} - $${s.price} - ${s.duration_minutes}min</span>
      <button onclick="deleteService(${s.id})" style="background: #ff6b6b;">Eliminar</button>
    </div>
  `).join('');
}

document.getElementById('service-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('s-name').value;
  const price = parseFloat(document.getElementById('s-price').value);
  const duration_minutes = parseInt(document.getElementById('s-duration').value);
  const category = document.getElementById('s-category').value;

  await fetch('/api/services', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, price, duration_minutes, category })
  });
  document.getElementById('service-form').reset();
  loadServicesAdmin();
});

async function deleteService(id) {
  if (!confirm('¿Eliminar este servicio?')) return;
  await fetch(`/api/services/${id}`, { method: 'DELETE' });
  loadServicesAdmin();
}

// --- Citas y Pagos ---
async function loadAppointmentsAdmin() {
  const res = await fetch('/api/appointments');
  const appts = await res.json();
  const container = document.getElementById('appointments-admin');
  
  if (!Array.isArray(appts) || appts.length === 0) {
    container.innerHTML = '<p>No hay citas agendadas.</p>';
    return;
  }

  container.innerHTML = appts.map(a => `
    <div class="order-admin" style="border-left: 4px solid ${a.payment_status === 'pagado' ? '#00b894' : '#ff6b6b'}">
      <p><strong>Cita #${a.id}</strong> - Cliente: ${a.client_name}</p>
      <p>Servicio: ${a.service_name} ($${a.price})</p>
      <p>Fecha: ${a.appointment_date.split('T')[0]} a las ${a.start_time.substring(0, 5)}</p>
      <p>Estado Cita: <span class="status ${a.status}">${a.status}</span></p>
      <p>Pago: <strong>${a.payment_status ? a.payment_status.toUpperCase() : 'PENDIENTE'}</strong></p>
      ${a.notes ? `<p><em>Notas: ${a.notes}</em></p>` : ''}
      
      <div style="display: flex; gap: 10px; margin-top: 10px; flex-wrap: wrap;">
        ${a.payment_proof ? `<button onclick="viewProof('${a.payment_proof}')" style="background: #6c5ce7;">Ver Comprobante</button>` : ''}
        
        ${a.status === 'pendiente' ? `<button onclick="updateStatus(${a.id}, 'confirmada')" style="background: #00b894;">✅ Confirmar</button>` : ''}
        
        ${a.payment_status !== 'pagado' ? `<button onclick="updatePaymentStatus(${a.id}, 'pagado')" style="background: #e17055;">💵 Marcar Pagado</button>` : ''}
        
        ${a.status !== 'cancelada' && a.status !== 'completada' ? `<button onclick="updateStatus(${a.id}, 'cancelada')" style="background: #d63031;">❌ Cancelar</button>` : ''}
      </div>
    </div>
  `).join('');
}

function viewProof(base64) {
  const win = window.open();
  win.document.write(`<iframe src="${base64}" frameborder="0" style="border:0; top:0px; left:0px; bottom:0px; right:0px; width:100%; height:100%;" allowfullscreen></iframe>`);
}

async function updateStatus(id, status) {
  if (!confirm(`¿Cambiar estado de la cita a ${status}?`)) return;
  await fetch(`/api/appointments/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  loadAppointmentsAdmin();
}

async function updatePaymentStatus(id, status) {
  await fetch(`/api/appointments/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payment_status: status })
  });
  loadAppointmentsAdmin();
}

// --- Cobro Masivo ---
async function chargeAll() {
  if (!confirm('¿Enviar notificación push a TODOS los clientes con deudas pendientes?')) return;
  const res = await fetch('/api/admin/charge-all', { method: 'POST' });
  const data = await res.json();
  alert(data.message || 'Cobros enviados');
}

// --- Push Notifications ---
async function subscribeToPush(userId) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array('BGjDIWk84B3XzI5MGUQl5N1-xd7pBBPWMZ3DBCur1zhWT2vgECwdnzxDbRBUpboIFmPw6fukYAJas7EP9Icpl5s') 
      });
    }
    await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: userId, subscription })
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
