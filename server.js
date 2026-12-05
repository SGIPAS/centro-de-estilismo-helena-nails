// server.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const { pool, run, get, all, initDB } = require('./database');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Configurar Web Push
webpush.setVapidDetails(
  'mailto:helenabellezaocp@gmail.com', // Cambia esto por tu correo
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

// --- UTILIDADES ---
const hashPassword = (pass) => crypto.createHash('sha256').update(pass).digest('hex');

// --- RUTAS DE AUTENTICACIÓN Y SETTINGS ---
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
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/admin/status', async (req, res) => {
  const settings = await get('SELECT admin_password_hash FROM settings WHERE id = 1');
  res.json({ configured: !!(settings && settings.admin_password_hash) });
});

app.post('/api/admin/setup', async (req, res) => {
  const { password } = req.body;
  const hash = hashPassword(password);
  await run(`INSERT INTO settings (id, admin_password_hash) VALUES (1, $1) 
             ON CONFLICT (id) DO UPDATE SET admin_password_hash = $1`, [hash]);
  res.json({ success: true });
});

app.get('/api/settings', async (req, res) => {
  const settings = await get('SELECT opening_hour, closing_hour, payment_info FROM settings WHERE id = 1');
  res.json(settings || { opening_hour: '08:00', closing_hour: '18:00', payment_info: '' });
});

app.post('/api/settings', async (req, res) => {
  const { opening_hour, closing_hour, payment_info } = req.body;
  await run(`UPDATE settings SET opening_hour = $1, closing_hour = $2, payment_info = $3 WHERE id = 1`, 
            [opening_hour, closing_hour, payment_info]);
  res.json({ success: true });
});

// --- RUTAS DE SERVICIOS ---
app.get('/api/services', async (req, res) => {
  const services = await all('SELECT * FROM services ORDER BY category, name');
  res.json(services);
});

app.post('/api/services', async (req, res) => {
  const { name, description, price, duration_minutes, category } = req.body;
  await run('INSERT INTO services (name, description, price, duration_minutes, category) VALUES ($1, $2, $3, $4, $5)', 
            [name, description, price, duration_minutes, category]);
  res.json({ success: true });
});

app.put('/api/services/:id', async (req, res) => {
  const { name, description, price, duration_minutes, category } = req.body;
  await run('UPDATE services SET name=$1, description=$2, price=$3, duration_minutes=$4, category=$5 WHERE id=$6', 
            [name, description, price, duration_minutes, category, req.params.id]);
  res.json({ success: true });
});

app.delete('/api/services/:id', async (req, res) => {
  await run('DELETE FROM services WHERE id = $1', [req.params.id]);
  res.json({ success: true });
});

// --- RUTAS DE CITAS (El núcleo robusto) ---
app.post('/api/appointments', async (req, res) => {
  const { userId, serviceId, date, time, notes } = req.body;
  
  try {
    // 1. Obtener la duración del servicio
    const service = await get('SELECT duration_minutes FROM services WHERE id = $1', [serviceId]);
    if (!service) return res.status(404).json({ error: 'Servicio no encontrado' });

    // 2. Verificar choque de horarios (Lógica simple de solapamiento)
    // Busca si hay alguna cita ese día que se cruce con la nueva
    const conflict = await get(`
      SELECT a.id FROM appointments a
      JOIN services s ON a.service_id = s.id
      WHERE a.appointment_date = $1 
      AND a.status != 'cancelada'
      AND (
        (a.start_time <= $2::time AND (a.start_time + (s.duration_minutes || ' minutes')::interval) > $2::time)
        OR
        (a.start_time >= $2::time AND a.start_time < ($2::time + ($3 || ' minutes')::interval))
      )
    `, [date, time, service.duration_minutes]);

    if (conflict) {
      return res.status(400).json({ error: 'El horario seleccionado ya está ocupado. Por favor elige otro.' });
    }

    // 3. Crear la cita
    await run(`INSERT INTO appointments (user_id, service_id, appointment_date, start_time, notes) 
               VALUES ($1, $2, $3, $4, $5)`, 
               [userId, serviceId, date, time, notes]);

    // 4. Notificar al Admin (Push en segundo plano)
    const subs = await all('SELECT * FROM push_subscriptions');
    const payload = JSON.stringify({ 
      title: '📅 Nueva Cita Agendada', 
      body: `Cliente agendó para el ${date} a las ${time}.` 
    });
    subs.forEach(sub => {
      webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload).catch(() => {});
    });

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/appointments', async (req, res) => {
  const { userId } = req.query;
  let query = `
    SELECT a.*, s.name as service_name, s.price, u.name as client_name
    FROM appointments a
    JOIN services s ON a.service_id = s.id
    JOIN users u ON a.user_id = u.id
  `;
  let params = [];
  if (userId) {
    query += ' WHERE a.user_id = $1';
    params.push(userId);
  }
  query += ' ORDER BY a.appointment_date DESC, a.start_time ASC';
  
  const appointments = await all(query, params);
  res.json(appointments);
});

app.put('/api/appointments/:id/status', async (req, res) => {
  const { status } = req.body;
  await run('UPDATE appointments SET status = $1 WHERE id = $2', [status, req.params.id]);
  
  if (status === 'confirmada') {
    // Notificar al cliente (si tuviera su suscripción asociada, aquí simplificado a broadcast)
    const appointment = await get('SELECT u.name, a.appointment_date, a.start_time FROM appointments a JOIN users u ON a.user_id = u.id WHERE a.id = $1', [req.params.id]);
    // Aquí podrías buscar la suscripción específica del user_id
  }
  res.json({ success: true });
});

// --- GENERADOR DE CALENDARIO (.ICS) ---
app.get('/api/appointments/:id/ics', async (req, res) => {
  const appt = await get(`
    SELECT a.appointment_date, a.start_time, a.notes, s.name as service_name, s.duration_minutes, u.name as client_name
    FROM appointments a
    JOIN services s ON a.service_id = s.id
    JOIN users u ON a.user_id = u.id
    WHERE a.id = $1
  `, [req.params.id]);

  if (!appt) return res.status(404).send('Cita no encontrada');

  // Formatear fechas para ICS (YYYYMMDDTHHMMSS)
  const dateStr = appt.appointment_date.toISOString().split('T')[0].replace(/-/g, '');
  const timeStr = appt.start_time.replace(/:/g, '').substring(0, 6);
  const startDateTime = `${dateStr}T${timeStr}00`;
  
  // Calcular fin
  const end = new Date(`${appt.appointment_date.toISOString().split('T')[0]}T${appt.start_time}`);
  end.setMinutes(end.getMinutes() + appt.duration_minutes);
  const endDateTime = end.toISOString().replace(/-|:|\.\d+/g, '');

  const icsContent = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Helena Nails//ES
BEGIN:VEVENT
SUMMARY:${appt.service_name} - Helena Nails
DESCRIPTION:Cita para ${appt.client_name}. Notas: ${appt.notes || 'Ninguna'}
DTSTART;TZID=America/Caracas:${startDateTime}
DTEND;TZID=America/Caracas:${endDateTime}
STATUS:CONFIRMED
BEGIN:VALARM
TRIGGER:-PT2H
ACTION:DISPLAY
DESCRIPTION:Recordatorio de cita en Helena Nails
END:VALARM
END:VEVENT
END:VCALENDAR`;

  res.setHeader('Content-Type', 'text/calendar');
  res.setHeader('Content-Disposition', `attachment; filename="cita-${appt.id}.ics"`);
  res.send(icsContent);
});

// --- SUSCRIPCIÓN PUSH ---
app.post('/api/subscribe', async (req, res) => {
  const { userId, subscription } = req.body;
  const { endpoint, keys } = subscription;
  try {
    await run(`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) 
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4
    `, [userId || null, endpoint, keys.p256dh, keys.auth]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- INICIO ---
const PORT = process.env.PORT || 3000;
initDB().then(() => {
  app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`));
}).catch(console.error);
