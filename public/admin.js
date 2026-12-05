document.addEventListener('DOMContentLoaded', async () => {
  const res = await fetch('/api/admin/status');
  const data = await res.json();
  if (data.configured) {
    document.getElementById('admin-login').classList.remove('hidden');
  } else {
    document.getElementById('admin-setup').classList.remove('hidden');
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
  loadAdminData();
}

function logout() { location.reload(); }

async function loadAdminData() {
  // Cargar Settings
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

// --- Citas ---
async function loadAppointmentsAdmin() {
  const res = await fetch('/api/appointments');
  const appts = await res.json();
  const container = document.getElementById('appointments-admin');
  
  if (appts.length === 0) {
    container.innerHTML = '<p>No hay citas agendadas.</p>';
    return;
  }

  container.innerHTML = appts.map(a => `
    <div class="order-admin" style="border-left: 4px solid ${a.status === 'confirmada' ? '#00b894' : '#fdcb6e'}">
      <p><strong>Cita #${a.id}</strong> - Cliente: ${a.client_name}</p>
      <p>Servicio: ${a.service_name} ($${a.price})</p>
      <p>Fecha: ${a.appointment_date.split('T')[0]} a las ${a.start_time.substring(0, 5)}</p>
      <p>Estado: <span class="status ${a.status}">${a.status}</span></p>
      ${a.notes ? `<p><em>Notas: ${a.notes}</em></p>` : ''}
      
      <div style="display: flex; gap: 10px; margin-top: 10px;">
        ${a.status === 'pendiente' ? `
          <button onclick="updateStatus(${a.id}, 'confirmada')" style="background: #00b894;">✅ Confirmar</button>
        ` : ''}
        ${a.status !== 'cancelada' && a.status !== 'completada' ? `
          <button onclick="updateStatus(${a.id}, 'completada')" style="background: #0984e3;">✔️ Completada</button>
          <button onclick="updateStatus(${a.id}, 'cancelada')" style="background: #ff6b6b;">❌ Cancelar</button>
        ` : ''}
      </div>
    </div>
  `).join('');
}

async function updateStatus(id, status) {
  if (!confirm(`¿Cambiar estado a ${status}?`)) return;
  await fetch(`/api/appointments/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  loadAppointmentsAdmin();
}
