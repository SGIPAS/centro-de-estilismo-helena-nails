const VAPID_PUBLIC_KEY =
  'BGjDIWk84B3XzI5MGUQl5N1-xd7pBBPWMZ3DBCur1zhWT2vgECwdnzxDbRBUpboIFmPw6fukYAJas7EP9Icpl5s';

let currentDashboard = [];

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const res = await fetch('/api/admin/status');
    const data = await res.json();
    if (data.configured) {
      document.getElementById('admin-login').classList.remove('hidden');
    } else {
      document.getElementById('admin-setup').classList.remove('hidden');
    }
  } catch (e) {
    alert('Error conectando con el servidor.');
  }
  updatePushBadge();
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

  localStorage.setItem('em_admin', '1');
  document.getElementById('admin-login').classList.add('hidden');
  document.getElementById('admin-content').classList.remove('hidden');

  await subscribeToPush(0);
  await loadAdminData();
  updatePushBadge();
}

function logout() {
  localStorage.removeItem('em_admin');
  location.reload();
}

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  document.getElementById('tab-' + tab).classList.remove('hidden');
}

// ================= PUSH =================
async function updatePushBadge() {
  const badge = document.getElementById('push-badge');
  if (!badge) return;
  try {
    const r = await fetch('/api/push/admin-status');
    const data = await r.json();
    if (data.count > 0) {
      badge.textContent = `Push admin: ${data.count} dispositivo(s)`;
      badge.classList.add('confirmada');
    } else {
      badge.textContent = 'Push admin: sin suscripción';
      badge.classList.remove('confirmada');
    }
  } catch {
    badge.textContent = 'Push: error';
  }
}

async function subscribeToPush(userId) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return alert('Este navegador no soporta Web Push.');
  }
  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    if (Notification.permission === 'default') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return alert('Permiso de notificaciones denegado.');
    }

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
      });
    }

    const res = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, subscription })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'No se pudo guardar suscripción');

    updatePushBadge();
  } catch (err) {
    console.warn('Push error:', err);
    alert('No se pudo activar push: ' + err.message);
  }
}

async function testPush() {
  const res = await fetch('/api/push/test', { method: 'POST' });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Error enviando push de prueba');
  alert(`Push enviado. Enviados: ${data.sent}, Fallidos: ${data.failed}, Suscripciones: ${data.subscriptions}`);
  if (data.errors && data.errors.length) console.warn('Errores push:', data.errors);
}

// ================= DATOS =================
async function loadAdminData() {
  const sRes = await fetch('/api/settings');
  const settings = await sRes.json();
  document.getElementById('opening_hour').value = settings.opening_hour || '08:00';
  document.getElementById('closing_hour').value = settings.closing_hour || '18:00';

  loadServicesAdmin();
  loadDashboard();
}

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

async function loadServicesAdmin() {
  const res = await fetch('/api/services');
  const services = await res.json();
  const container = document.getElementById('services-admin');
  container.innerHTML = services.map(s => `
    <div class="product-row">
      <span>${s.name} · $${Number(s.price).toFixed(2)} · ${s.duration_minutes} min · ${s.category || ''}</span>
      <button onclick="deleteService(${s.id})" style="background:#8f2f2a;color:#fff;border-color:#c96b62;">Eliminar</button>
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

// ================= DASHBOARD =================
document.addEventListener('change', (e) => {
  if (e.target.id === 'filter-period') {
    const custom = document.getElementById('custom-range');
    custom.classList.toggle('hidden', e.target.value !== 'custom');
  }
});

async function loadDashboard() {
  const period = document.getElementById('filter-period').value;
  const status = document.getElementById('filter-status').value;
  const payment_status = document.getElementById('filter-payment').value;

  const params = new URLSearchParams({ period, status, payment_status });
  if (period === 'custom') {
    const from = document.getElementById('filter-from').value;
    const to = document.getElementById('filter-to').value;
    if (from && to) {
      params.set('from', from);
      params.set('to', to);
    }
  }

  try {
    const res = await fetch('/api/admin/dashboard?' + params.toString());
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error cargando dashboard');

    currentDashboard = data.appointments || [];
    renderKPIs(data.kpis);
    renderAppointmentsTable(currentDashboard);
    renderMovementsTable(currentDashboard);
    renderFinanceSummary(data.kpis);
    handleDeepLink();
  } catch (e) {
    console.error(e);
    alert('Error cargando dashboard: ' + e.message);
  }
}

function fmtMoney(n) {
  return '$' + Number(n || 0).toFixed(2);
}

function renderKPIs(k) {
  document.getElementById('kpi-total').textContent = k.total || 0;
  document.getElementById('kpi-estados').textContent =
    `${k.pendientes} pend · ${k.confirmadas} conf · ${k.completadas} compl · ${k.canceladas} canc`;
  document.getElementById('kpi-planteado').textContent = fmtMoney(k.planteado);
  document.getElementById('kpi-recaudado').textContent = fmtMoney(k.recaudado);
  document.getElementById('kpi-porcobrar').textContent = fmtMoney(k.por_cobrar);
  document.getElementById('kpi-descuentos').textContent = fmtMoney(k.descuentos);
}

function renderFinanceSummary(k) {
  document.getElementById('fin-recaudado').textContent = fmtMoney(k.recaudado);
  document.getElementById('fin-porcobrar').textContent = fmtMoney(k.por_cobrar);
  document.getElementById('fin-descuentos').textContent = fmtMoney(k.descuentos);
}

function renderAppointmentsTable(list) {
  const tbody = document.getElementById('appointments-admin');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;color:var(--muted);">No hay citas para este filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(a => {
    const expected = Number(a.expected_amount ?? a.base_price ?? 0);
    const discount = Number(a.discount_amount || 0);
    const actual = Number(a.total_amount ?? a.actual_amount ?? Math.max(0, expected - discount));
    const paid = Number(a.amount_paid || 0);
    const balance = Number(a.balance_due ?? Math.max(0, actual - paid));
    const payStatus = a.payment_status || 'pendiente';

    return `
      <tr data-appointment="${a.id}">
        <td>${String(a.appointment_date).slice(0, 10)}<br><small>${String(a.start_time).slice(0, 5)}</small></td>
        <td>${a.client_name}${a.notes ? `<br><small style="color:var(--muted);">${a.notes}</small>` : ''}</td>
        <td>${a.service_name}</td>
        <td><span class="status ${a.status}">${a.status}</span></td>
        <td><span class="status">${payStatus}</span></td>
        <td>${fmtMoney(expected)}</td>
        <td>${fmtMoney(discount)}</td>
        <td><strong>${fmtMoney(actual)}</strong></td>
        <td>${fmtMoney(paid)}</td>
        <td><strong>${fmtMoney(balance)}</strong></td>
        <td>
          <div style="display:flex; gap:.35rem; flex-wrap:wrap;">
            ${a.status === 'pendiente' ? `<button onclick="quickStatus(${a.id}, 'confirmada')" style="background:#2f7d4f;color:#fff;border-color:#4fa56d;">Confirmar</button>` : ''}
            ${a.status !== 'cancelada' && a.status !== 'completada' ? `<button onclick="quickStatus(${a.id}, 'completada')" style="background:#8a6d2f;color:#fff;border-color:#c49b4a;">Completar</button>` : ''}
            <button class="btn-ghost" onclick="openFinanceModal(${a.id})">Cobro / Verificar</button>
            ${a.payment_proof ? `<button class="btn-ghost" onclick="viewProofById(${a.id})">Comprobante</button>` : ''}
            ${a.status !== 'cancelada' && a.status !== 'completada' ? `<button onclick="quickStatus(${a.id}, 'cancelada')" style="background:#7a2622;color:#fff;border-color:#b84b44;">Cancelar</button>` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderMovementsTable(list) {
  const tbody = document.getElementById('movements-admin');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="11" style="text-align:center;color:var(--muted);">Sin movimientos en este período.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(a => {
    const expected = Number(a.expected_amount ?? a.base_price ?? 0);
    const discount = Number(a.discount_amount || 0);
    const actual = Number(a.total_amount ?? a.actual_amount ?? Math.max(0, expected - discount));
    const paid = Number(a.amount_paid || 0);
    const balance = Number(a.balance_due ?? Math.max(0, actual - paid));

    return `
      <tr>
        <td>${String(a.appointment_date).slice(0, 10)}</td>
        <td>${a.client_name}</td>
        <td>${a.service_name}</td>
        <td>${a.payment_method === 'efectivo' ? 'Efectivo' : (a.payment_method || 'Pago Móvil')}</td>
        <td>${fmtMoney(expected)}</td>
        <td>${fmtMoney(discount)}</td>
        <td><strong>${fmtMoney(actual)}</strong></td>
        <td>${fmtMoney(paid)}</td>
        <td><strong>${fmtMoney(balance)}</strong></td>
        <td>${(a.payment_status || 'pendiente').toUpperCase()}</td>
        <td>${a.payment_proof ? `<button class="btn-ghost" onclick="viewProofById(${a.id})">Ver</button>` : '—'}</td>
      </tr>
    `;
  }).join('');
}

async function quickStatus(id, status) {
  if (!confirm(`¿Cambiar estado de la cita a "${status}"?`)) return;
  await fetch(`/api/appointments/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  loadDashboard();
}

function openFinanceModal(id) {
  const a = currentDashboard.find(x => Number(x.id) === Number(id));
  if (!a) return;

  document.getElementById('fin-id').value = a.id;
  document.getElementById('fin-modal-id').textContent = a.id;

  const expected = Number(a.expected_amount ?? a.base_price ?? 0);
  const discount = Number(a.discount_amount || 0);
  const actual = Number(a.total_amount ?? a.actual_amount ?? Math.max(0, expected - discount));
  const paid = Number(a.amount_paid || 0);
  const balance = Number(a.balance_due ?? Math.max(0, actual - paid));

  document.getElementById('fin-expected').value = expected.toFixed(2);
  document.getElementById('fin-discount').value = discount.toFixed(2);
  document.getElementById('fin-actual').value = actual.toFixed(2);
  document.getElementById('fin-paid').value = paid.toFixed(2);
  document.getElementById('fin-balance').value = balance.toFixed(2);
  document.getElementById('fin-abono').value = balance > 0 ? balance.toFixed(2) : '0.00';
  document.getElementById('fin-reference').value = a.payment_reference || '';
  document.getElementById('fin-method').value = a.payment_method || 'pago_movil';
  document.getElementById('fin-payment-status').value = a.payment_status || 'pendiente';
  document.getElementById('fin-notes').value = a.admin_notes || '';

  const proofContainer = document.getElementById('fin-proof-container');
  const proofImg = document.getElementById('fin-proof-img');

  if (a.payment_proof) {
    proofContainer.classList.remove('hidden');
    proofImg.src = a.payment_proof;
  } else {
    proofContainer.classList.add('hidden');
    proofImg.src = '';
  }

  document.getElementById('finance-modal').classList.remove('hidden');
}

function closeFinanceModal() {
  document.getElementById('finance-modal').classList.add('hidden');
}

function viewProofCurrent() {
  const id = document.getElementById('fin-id').value;
  viewProofById(Number(id));
}

function viewProofById(id) {
  const a = currentDashboard.find(x => Number(x.id) === Number(id));
  if (!a || !a.payment_proof) return alert('Esta cita no tiene comprobante.');
  viewProof(a.payment_proof);
}

function viewProof(base64) {
  const win = window.open();
  win.document.write(`<iframe src="${base64}" style="border:0; width:100%; height:100vh;" allowfullscreen></iframe>`);
}

async function verifyPayment() {
  const id = document.getElementById('fin-id').value;
  const amount = parseFloat(document.getElementById('fin-abono').value);
  const reference = document.getElementById('fin-reference').value.trim();
  const method = document.getElementById('fin-method').value;

  if (isNaN(amount) || amount <= 0) {
    return alert('Indica el monto del abono o pago recibido.');
  }

  const res = await fetch(`/api/appointments/${id}/verify-payment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount, reference, method })
  });

  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Error registrando pago');

  if (data.payment_status === 'pagado') {
    alert('Pago total confirmado. La cita quedó completada y la clienta fue notificada.');
  } else {
    alert(`Abono registrado. Saldo pendiente: ${fmtMoney(data.balance_due)}. La clienta fue notificada.`);
  }

  closeFinanceModal();
  loadDashboard();
}

async function saveFinance() {
  const id = document.getElementById('fin-id').value;
  const payload = {
    expected_amount: parseFloat(document.getElementById('fin-expected').value) || 0,
    discount_amount: parseFloat(document.getElementById('fin-discount').value) || 0,
    actual_amount: parseFloat(document.getElementById('fin-actual').value),
    payment_method: document.getElementById('fin-method').value,
    payment_status: document.getElementById('fin-payment-status').value,
    admin_notes: document.getElementById('fin-notes').value,
    payment_reference: document.getElementById('fin-reference').value.trim()
  };
  if (isNaN(payload.actual_amount)) delete payload.actual_amount;

  const res = await fetch(`/api/appointments/${id}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    return alert(d.error || 'Error guardando ajuste');
  }

  closeFinanceModal();
  loadDashboard();
}

function handleDeepLink() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('appointment');
  if (!id) return;

  const a = currentDashboard.find(x => Number(x.id) === Number(id));
  if (a) {
    switchTab('citas');
    openFinanceModal(Number(id));
    window.history.replaceState({}, '', '/admin.html');
  }
}

async function chargeAll() {
  if (!confirm('¿Enviar notificación push a TODAS las clientas con deudas pendientes?')) return;
  const res = await fetch('/api/admin/charge-all', { method: 'POST' });
  const data = await res.json();
  alert(data.message || 'Cobros enviados');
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
