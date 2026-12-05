// server.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const { pool, run, get, all, initDB } = require('./database');

const app = express();
// Aumentar el límite para permitir subir imágenes en Base64
app.use(express.json({ limit: '10mb' })); 
app.use(express.static(path.join(__dirname, 'public')));

webpush.setVapidDetails(
  'mailto:tu-correo@ejemplo.com', // Asegúrate de que este sea tu correo real
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

const hashPassword = (pass) => crypto.createHash('sha256').update(pass).digest('hex');

// --- RUTAS DE AUTENTICACIÓN ---
app.post('/api/login', async (req, res) => {
  const { name, password, isAdmin } = req.body;
  try {
    if (isAdmin) {
      const settings = await get('SELECT admin_password_hash FROM settings WHERE id = 1');
      if (!settings || settings.admin_password_hash !== hashPassword(password)) {
        return res.status(401).json({ error: 'Contraseña incorrecta' });
      }
      return res.json({ id: 0, name: 'admin', role: 'admin' });
    }
    let user = await get('SELECT * FROM users WHERE name = $1', [name]);
    if (!user) {
      const result = await run('INSERT INTO users (name, role) VALUES ($1, $2) RETURNING id', [name, 'cliente']);
      user = { id: result.lastID, name, role: 'cliente' };
    }
    res.json(user);
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('/api/admin/status', async (req, res) => {
  const settings = await get('SELECT admin_password_hash FROM settings WHERE id = 1');
  res.json({ configured: !!(settings && settings.admin_password_hash) });
});

app.post('/api/admin/setup', async (req, res) => {
  const { password } = req.body;
  await run(`INSERT INTO settings (id, admin_password_hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET admin_password_hash = $1`, [hashPassword(password)]);
  res.json({ success: true });
});

app.get('/api/settings', async (req, res) => {
  const settings = await get('SELECT opening_hour, closing_hour, payment_info FROM settings WHERE id = 1');
  res.json(settings || { opening_hour: '08:00', closing_hour: '18:00', payment_info: 'Pago Móvil: Banesco 0414-1234567' });
});

// --- RUTAS DE SERVICIOS ---
app.get('/api/services', async (req, res) => {
  res.json(await all('SELECT * FROM services ORDER BY category, name'));
});

app.post('/api/services', async (req, res) => {
  const { name, description, price, duration_minutes, category } = req.body;
  await run('INSERT INTO services (name, description, price, duration_minutes, category) VALUES ($1, $2, $3, $4, $5)', [name, description, price, duration_minutes, category]);
  res.json({ success: true });
});

// --- RUTAS DE CITAS ---
app.post('/api/appointments', async (req, res) => {
  const { userId, serviceId, date, time, notes, payment_method } = req.body;
  try {
    const service = await get('SELECT duration_minutes FROM services WHERE id = $1', [serviceId]);
    
    // Verificar solapamiento
    const conflict = await get(`
      SELECT a.id FROM appointments a JOIN services s ON a.service_id = s.id
      WHERE a.appointment_date = $1 AND a.status != 'cancelada'
      AND ((a.start_time <= $2::time AND (a.start_time + (s.duration_minutes || ' minutes')::interval) > $2::time)
      OR (a.start_time >= $2::time AND a.start_time < ($2::time + ($3 || ' minutes')::interval)))
    `, [date, time, service.duration_minutes]);

    if (conflict) return res.status(400).json({ error: 'El horario ya está ocupado.' });

    await run(`INSERT INTO appointments (user_id, service_id, appointment_date, start_time, notes, payment_method) 
               VALUES ($1, $2, $3, $4, $5, $6)`, [userId, serviceId, date, time, notes, payment_method || 'pago_movil']);

    // Notificar al Admin
    const subs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL'); // Asumiendo que el admin se suscribe sin user_id o con un id especial
    const payload = JSON.stringify({ title: '📅 Nueva Cita', body: `Cliente agendó para el ${date} a las ${time}.` });
    subs.forEach(sub => webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload).catch(() => {}));

    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get('/api/appointments', async (req, res) => {
  const { userId } = req.query;
  let query = `SELECT a.*, s.name as service_name, s.price, u.name as client_name FROM appointments a JOIN services s ON a.service_id = s.id JOIN users u ON a.user_id = u.id`;
  let params = [];
  if (userId) { query += ' WHERE a.user_id = $1'; params.push(userId); }
  query += ' ORDER BY a.appointment_date DESC, a.start_time ASC';
  res.json(await all(query, params));
});

// Subir comprobante (Se guarda como Base64 en la DB por simplicidad en Vercel)
app.post('/api/appointments/:id/pay', async (req, res) => {
  const { imageBase64 } = req.body;
  await run(`UPDATE appointments SET payment_proof = $1, payment_status = 'en_revision' WHERE id = $2`, [imageBase64, req.params.id]);
  
  // Push al admin
  const subs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
  const payload = JSON.stringify({ title: '💰 Pago Reportado', body: 'Un cliente subió un comprobante de pago.' });
  subs.forEach(sub => webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload).catch(() => {}));

  res.json({ success: true });
});

// Notificar pago en efectivo
app.post('/api/appointments/:id/cash', async (req, res) => {
  await run(`UPDATE appointments SET payment_status = 'efectivo_pendiente' WHERE id = $1`, [req.params.id]);
  
  const subs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
  const payload = JSON.stringify({ title: '💵 Pago en Efectivo', body: 'Un cliente pagará en efectivo en el salón.' });
  subs.forEach(sub => webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload).catch(() => {}));

  res.json({ success: true });
});

app.put('/api/appointments/:id/status', async (req, res) => {
  const { status, payment_status } = req.body;
  if (status) await run('UPDATE appointments SET status = $1 WHERE id = $2', [status, req.params.id]);
  if (payment_status) await run('UPDATE appointments SET payment_status = $1 WHERE id = $2', [payment_status, req.params.id]);
  res.json({ success: true });
});

// --- RUTA PARA COBRAR A TODOS LOS DEUDORES ---
app.post('/api/admin/charge-all', async (req, res) => {
  try {
    // Buscar usuarios con citas no pagadas
    const debtors = await all(`
      SELECT DISTINCT user_id FROM appointments 
      WHERE payment_status IN ('pendiente', 'efectivo_pendiente') 
      AND status != 'cancelada'
    `);

    if (debtors.length === 0) return res.json({ message: 'No hay deudores pendientes.' });

    const userIds = debtors.map(d => d.user_id);
    // Obtener las suscripciones push de esos usuarios
    const subs = await all(`SELECT * FROM push_subscriptions WHERE user_id = ANY($1::int[])`, [userIds]);

    const payload = JSON.stringify({ 
      title: '💅 Helena Nails', 
      body: 'Hola. Te recordamos que tienes un saldo pendiente. Para seguir ofreciéndote el mejor servicio, te invitamos a ponerte al día. ¡Gracias!' 
    });

    let sentCount = 0;
    for (const sub of subs) {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload)
        .then(() => sentCount++)
        .catch(() => {});
    }

    res.json({ success: true, message: `Cobro enviado a ${sentCount} dispositivos.` });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- SUSCRIPCIÓN PUSH ---
app.post('/api/subscribe', async (req, res) => {
  const { userId, subscription } = req.body;
  const { endpoint, keys } = subscription;
  // Si userId es 0, significa que es el admin (usamos NULL para admin)
  const dbUserId = userId === 0 ? null : userId;
  try {
    await run(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4) ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4`, [dbUserId, endpoint, keys.p256dh, keys.auth]);
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

// --- INICIO ---
const PORT = process.env.PORT || 3000;

if (process.env.NODE_ENV !== 'production') {
  initDB().then(() => {
    app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`));
  }).catch(console.error);
}

// Exportar para Vercel
module.exports = app;