// server.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const { pool, run, get, all, initDB } = require('./database');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@helenanails.app',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

const hashPassword = (pass) =>
  crypto.createHash('sha256').update(pass).digest('hex');

let dbReady = null;
function ensureDB() {
  if (!dbReady) {
    dbReady = initDB().catch((err) => {
      dbReady = null;
      throw err;
    });
  }
  return dbReady;
}

app.use('/api', async (req, res, next) => {
  try {
    await ensureDB();
    next();
  } catch (err) {
    console.error('DB init error:', err);
    res.status(500).json({
      error: 'Error de base de datos: ' + err.message,
      hint: 'Revisa DATABASE_URL en Vercel (sin corchetes y con la contraseña correcta)'
    });
  }
});

app.get('/api/health', async (req, res) => {
  try {
    const r = await pool.query('SELECT NOW() as now');
    res.json({ ok: true, db: r.rows[0].now });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

async function sendPush(subs, payload) {
  if (!subs || !subs.length) return 0;
  const data = JSON.stringify(payload);
  let sent = 0;
  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification({
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth }
      }, data);
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await run('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]).catch(() => {});
      }
    }
  }));
  return sent;
}

// --- AUTH ---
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
    const cleanName = (name || '').trim();
    if (!cleanName) return res.status(400).json({ error: 'Nombre requerido' });

    let user = await get('SELECT * FROM users WHERE name = $1', [cleanName]);
    if (!user) {
      const result = await run(
        'INSERT INTO users (name, role) VALUES ($1, $2) RETURNING id',
        [cleanName, 'cliente']
      );
      user = { id: result.lastID, name: cleanName, role: 'cliente' };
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
  if (!password || password.length < 4) {
    return res.status(400).json({ error: 'Mínimo 4 caracteres' });
  }
  await run(
    `INSERT INTO settings (id, admin_password_hash) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET admin_password_hash = $1`,
    [hashPassword(password)]
  );
  res.json({ success: true });
});

app.get('/api/settings', async (req, res) => {
  const settings = await get(
    'SELECT opening_hour, closing_hour, payment_info FROM settings WHERE id = 1'
  );
  res.json(settings || { opening_hour: '08:00', closing_hour: '18:00', payment_info: '' });
});

app.post('/api/settings', async (req, res) => {
  const { opening_hour, closing_hour, payment_info } = req.body;
  await run(
    `UPDATE settings SET opening_hour = $1, closing_hour = $2, payment_info = $3 WHERE id = 1`,
    [opening_hour, closing_hour, payment_info || '']
  );
  res.json({ success: true });
});

// --- SERVICIOS ---
app.get('/api/services', async (req, res) => {
  try {
    const services = await all('SELECT * FROM services ORDER BY category, name');
    res.json(services);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/services', async (req, res) => {
  const { name, description, price, duration_minutes, category } = req.body;
  await run(
    `INSERT INTO services (name, description, price, duration_minutes, category)
     VALUES ($1, $2, $3, $4, $5)`,
    [name, description || '', price, duration_minutes, category]
  );
  res.json({ success: true });
});

app.put('/api/services/:id', async (req, res) => {
  const { name, description, price, duration_minutes, category } = req.body;
  await run(
    `UPDATE services SET name=$1, description=$2, price=$3, duration_minutes=$4, category=$5 WHERE id=$6`,
    [name, description || '', price, duration_minutes, category, req.params.id]
  );
  res.json({ success: true });
});

app.delete('/api/services/:id', async (req, res) => {
  await run('DELETE FROM services WHERE id = $1', [req.params.id]);
  res.json({ success: true });
});

// --- CITAS ---
app.post('/api/appointments', async (req, res) => {
  const { userId, serviceId, date, time, notes, payment_method } = req.body;
  try {
    const service = await get('SELECT duration_minutes FROM services WHERE id = $1', [serviceId]);
    if (!service) return res.status(404).json({ error: 'Servicio no encontrado' });

    const conflict = await get(`
      SELECT a.id FROM appointments a
      JOIN services s ON a.service_id = s.id
      WHERE a.appointment_date = $1
        AND a.status != 'cancelada'
        AND (
          a.start_time < ($2::time + make_interval(mins => $3::int))
          AND (a.start_time + make_interval(mins => s.duration_minutes)) > $2::time
        )
    `, [date, time, service.duration_minutes]);

    if (conflict) {
      return res.status(400).json({
        error: 'El horario seleccionado ya está ocupado. Por favor elige otro.'
      });
    }

    await run(`
      INSERT INTO appointments
      (user_id, service_id, appointment_date, start_time, notes, payment_method)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [userId, serviceId, date, time, notes || '', payment_method || 'pago_movil']);

    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
    await sendPush(adminSubs, {
      title: '📅 Nueva cita agendada',
      body: `Una clienta agendó para el ${date} a las ${time}.`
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
  const params = [];
  if (userId) {
    query += ' WHERE a.user_id = $1';
    params.push(userId);
  }
  query += ' ORDER BY a.appointment_date DESC, a.start_time ASC';
  res.json(await all(query, params));
});

app.put('/api/appointments/:id/status', async (req, res) => {
  const { status, payment_status } = req.body;
  try {
    if (status) {
      await run('UPDATE appointments SET status = $1 WHERE id = $2', [status, req.params.id]);
      if (status === 'confirmada') {
        const appt = await get(`
          SELECT a.user_id, a.appointment_date, a.start_time, s.name as service_name
          FROM appointments a JOIN services s ON a.service_id = s.id
          WHERE a.id = $1
        `, [req.params.id]);
        if (appt) {
          const userSubs = await all(
            'SELECT * FROM push_subscriptions WHERE user_id = $1',
            [appt.user_id]
          );
          await sendPush(userSubs, {
            title: '✨ Cita confirmada — EM NAILS',
            body: `Tu ${appt.service_name} quedó confirmada para el ${String(appt.appointment_date).slice(0, 10)} a las ${String(appt.start_time).slice(0, 5)}.`
          });
        }
      }
    }
    if (payment_status) {
      await run('UPDATE appointments SET payment_status = $1 WHERE id = $2', [
        payment_status,
        req.params.id
      ]);
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/appointments/:id/ics', async (req, res) => {
  const appt = await get(`
    SELECT a.id, a.appointment_date, a.start_time, a.notes,
           s.name as service_name, s.duration_minutes, u.name as client_name
    FROM appointments a
    JOIN services s ON a.service_id = s.id
    JOIN users u ON a.user_id = u.id
    WHERE a.id = $1
  `, [req.params.id]);

  if (!appt) return res.status(404).send('Cita no encontrada');

  const dateStr = String(appt.appointment_date).slice(0, 10).replace(/-/g, '');
  const startTime = String(appt.start_time).slice(0, 5);
  const [h, m] = startTime.split(':').map(Number);
  const endTotal = h * 60 + m + Number(appt.duration_minutes || 60);
  const endH = String(Math.floor((endTotal % 1440) / 60)).padStart(2, '0');
  const endM = String(endTotal % 60).padStart(2, '0');

  const startDateTime = `${dateStr}T${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00`;
  const endDateTime = `${dateStr}T${endH}${endM}00`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

  const icsContent = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//EM NAILS//ES
BEGIN:VEVENT
UID:cita-${appt.id}@emnails
DTSTAMP:${stamp}
SUMMARY:${appt.service_name} — EM NAILS
DESCRIPTION:Cita para ${appt.client_name}. Notas: ${appt.notes || 'Ninguna'}
DTSTART;TZID=America/Caracas:${startDateTime}
DTEND;TZID=America/Caracas:${endDateTime}
STATUS:CONFIRMED
BEGIN:VALARM
TRIGGER:-PT2H
ACTION:DISPLAY
DESCRIPTION:Recordatorio de tu cita en EM NAILS
END:VALARM
END:VEVENT
END:VCALENDAR`;

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="cita-${appt.id}.ics"`);
  res.send(icsContent);
});

app.post('/api/appointments/:id/pay', async (req, res) => {
  const { imageBase64 } = req.body;
  try {
    await run(
      `UPDATE appointments SET payment_proof = $1, payment_status = 'en_revision' WHERE id = $2`,
      [imageBase64, req.params.id]
    );
    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
    await sendPush(adminSubs, {
      title: '💰 Comprobante recibido',
      body: 'Una clienta subió un comprobante de pago para revisión.'
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/appointments/:id/cash', async (req, res) => {
  await run(
    `UPDATE appointments SET payment_status = 'efectivo_pendiente' WHERE id = $1`,
    [req.params.id]
  );
  const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
  await sendPush(adminSubs, {
    title: '💵 Pago en efectivo anunciado',
    body: 'Una clienta indicó que pagará en efectivo en el salón.'
  });
  res.json({ success: true });
});

app.post('/api/admin/charge-all', async (req, res) => {
  try {
    const debtors = await all(`
      SELECT DISTINCT user_id FROM appointments
      WHERE (payment_status IS NULL OR payment_status NOT IN ('pagado'))
        AND status != 'cancelada'
    `);
    if (!debtors.length) {
      return res.json({ success: true, message: 'No hay deudores pendientes.' });
    }
    const userIds = debtors.map((d) => d.user_id);
    const subs = await all(
      'SELECT * FROM push_subscriptions WHERE user_id = ANY($1::int[])',
      [userIds]
    );
    const sent = await sendPush(subs, {
      title: 'EM NAILS — Recordatorio de pago',
      body: 'Hola. Te recordamos que tienes un saldo pendiente por tu servicio en EM NAILS. Para seguir ofreciéndote una atención impecable, te invitamos a ponerte al día. Gracias.'
    });
    res.json({ success: true, message: `Recordatorio enviado a ${sent} dispositivo(s).` });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/subscribe', async (req, res) => {
  const { userId, subscription } = req.body;
  const { endpoint, keys } = subscription || {};
  if (!endpoint || !keys) return res.status(400).json({ error: 'Suscripción inválida' });
  const dbUserId = userId === 0 || userId === null ? null : userId;
  try {
    await run(`
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (endpoint)
      DO UPDATE SET user_id = $1, p256dh = $3, auth = $4
    `, [dbUserId, endpoint, keys.p256dh, keys.auth]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  ensureDB()
    .then(() => app.listen(PORT, () => console.log(`Servidor en puerto ${PORT}`)))
    .catch((err) => console.error('Error iniciando:', err));
}

module.exports = app;
