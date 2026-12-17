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
    process.env.VAPID_SUBJECT || 'mailto:admin@helenabelleza.app',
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
    res.status(500).json({ error: 'Error de base de datos: ' + err.message });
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
  if (!subs || !subs.length) return { sent: 0, failed: 0, errors: [] };
  const data = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  const errors = [];

  await Promise.all(subs.map(async (sub) => {
    try {
      await webpush.sendNotification({
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth }
      }, data);
      sent++;
    } catch (err) {
      failed++;
      errors.push({ status: err.statusCode, body: err.body || err.message });
      if (err.statusCode === 404 || err.statusCode === 410) {
        await run('DELETE FROM push_subscriptions WHERE endpoint = $1', [sub.endpoint]).catch(() => {});
      }
    }
  }));

  return { sent, failed, errors };
}

// ================= AUTH =================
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

// ================= SERVICIOS =================
app.get('/api/services', async (req, res) => {
  const services = await all('SELECT * FROM services ORDER BY category, name');
  res.json(services);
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

// ================= CITAS =================
app.post('/api/appointments', async (req, res) => {
  const { userId, serviceId, date, time, notes, payment_method } = req.body;
  try {
    const service = await get(
      'SELECT name, price, duration_minutes FROM services WHERE id = $1',
      [serviceId]
    );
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

    const inserted = await run(`
      INSERT INTO appointments
      (user_id, service_id, appointment_date, start_time, notes, payment_method,
       expected_amount, discount_amount, actual_amount, amount_paid)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $7, 0)
      RETURNING id
    `, [userId, serviceId, date, time, notes || '', payment_method || 'pago_movil', service.price]);

    const apptId = inserted.lastID;
    const client = await get('SELECT name FROM users WHERE id = $1', [userId]);
    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');

    await sendPush(adminSubs, {
      title: '🔔 Nueva reserva pendiente — EM NAILS',
      body: `${client ? client.name : 'Una clienta'} reservó ${service.name} ($${Number(service.price).toFixed(2)}) para el ${date} a las ${String(time).slice(0, 5)}.`,
      urgent: true,
      url: `/admin.html?appointment=${apptId}`,
      tag: 'nueva-cita-' + apptId
    });

    res.json({ success: true, id: apptId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/appointments', async (req, res) => {
  const { userId } = req.query;
  let query = `
    SELECT a.*, s.name as service_name, s.price, u.name as client_name,
      COALESCE(a.actual_amount, GREATEST(0, COALESCE(a.expected_amount, s.price) - COALESCE(a.discount_amount,0))) AS total_amount,
      GREATEST(0, COALESCE(a.actual_amount, GREATEST(0, COALESCE(a.expected_amount, s.price) - COALESCE(a.discount_amount,0))) - COALESCE(a.amount_paid,0)) AS balance_due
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

// Actualización de estado / ajustes sin registrar pago
app.put('/api/appointments/:id/status', async (req, res) => {
  const {
    status, payment_status, payment_method,
    expected_amount, discount_amount, actual_amount, admin_notes,
    payment_reference, amount_paid
  } = req.body;

  try {
    const current = await get(`
      SELECT a.*, s.price AS base_price
      FROM appointments a
      JOIN services s ON a.service_id = s.id
      WHERE a.id = $1
    `, [req.params.id]);

    if (!current) return res.status(404).json({ error: 'Cita no encontrada' });

    const baseExpected = current.expected_amount !== null && current.expected_amount !== undefined
      ? Number(current.expected_amount)
      : Number(current.base_price || 0);

    const newExpected = expected_amount !== undefined && expected_amount !== ''
      ? Number(expected_amount)
      : baseExpected;

    const newDiscount = discount_amount !== undefined && discount_amount !== ''
      ? Number(discount_amount)
      : Number(current.discount_amount || 0);

    const newActual = actual_amount !== undefined && actual_amount !== ''
      ? Number(actual_amount)
      : Math.max(0, newExpected - newDiscount);

    const newStatus = status || current.status;
    const newPaymentStatus = payment_status || current.payment_status || 'pendiente';
    const newPaymentMethod = payment_method || current.payment_method || 'pago_movil';
    const newAdminNotes = admin_notes !== undefined ? admin_notes : current.admin_notes;
    const newReference = payment_reference !== undefined ? payment_reference : current.payment_reference;

    let newPaid = amount_paid !== undefined && amount_paid !== ''
      ? Number(amount_paid)
      : Number(current.amount_paid || 0);

    if (newPaymentStatus === 'pagado' && (amount_paid === undefined || amount_paid === '')) {
      newPaid = newActual;
    }

    await run(`
      UPDATE appointments SET
        status = $1,
        payment_status = $2,
        payment_method = $3,
        expected_amount = $4,
        discount_amount = $5,
        actual_amount = $6,
        admin_notes = $7,
        payment_reference = $8,
        amount_paid = $9,
        payment_verified_at = CASE WHEN $2 = 'pagado' THEN COALESCE(payment_verified_at, NOW()) ELSE payment_verified_at END
      WHERE id = $10
    `, [newStatus, newPaymentStatus, newPaymentMethod, newExpected, newDiscount, newActual, newAdminNotes || '', newReference || '', newPaid, req.params.id]);

    if (status && status !== current.status) {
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
        const titles = {
          confirmada: '✨ Cita confirmada — EM NAILS',
          cancelada: '❌ Cita cancelada — EM NAILS',
          completada: '💅 Servicio completado — EM NAILS'
        };
        if (titles[status]) {
          await sendPush(userSubs, {
            title: titles[status],
            body: `${appt.service_name} · ${String(appt.appointment_date).slice(0, 10)} a las ${String(appt.start_time).slice(0, 5)}.`,
            urgent: status === 'confirmada',
            url: '/'
          });
        }
      }
    }

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ================= VERIFICAR PAGO / ABONO =================
app.post('/api/appointments/:id/verify-payment', async (req, res) => {
  const { amount, reference, method } = req.body;

  try {
    const current = await get(`
      SELECT a.*, s.price AS base_price, s.name AS service_name
      FROM appointments a
      JOIN services s ON a.service_id = s.id
      WHERE a.id = $1
    `, [req.params.id]);

    if (!current) return res.status(404).json({ error: 'Cita no encontrada' });

    const total = Number(
      current.actual_amount !== null && current.actual_amount !== undefined
        ? current.actual_amount
        : Math.max(0, Number(current.expected_amount ?? current.base_price ?? 0) - Number(current.discount_amount || 0))
    );

    const paidBefore = Number(current.amount_paid || 0);
    const abono = amount !== undefined && amount !== '' ? Number(amount) : 0;

    if (isNaN(abono) || abono < 0) {
      return res.status(400).json({ error: 'Monto de abono inválido' });
    }

    const paidAfter = paidBefore + abono;
    const isFull = paidAfter >= total - 0.01;
    const newPaymentStatus = isFull ? 'pagado' : 'abonado';
    const newStatus = isFull ? 'completada' : current.status;
    const finalPaid = isFull ? total : paidAfter;

    await run(`
      UPDATE appointments SET
        amount_paid = $1,
        payment_status = $2,
        status = $3,
        payment_reference = $4,
        payment_method = COALESCE($5, payment_method),
        payment_verified_at = NOW()
      WHERE id = $6
    `, [
      finalPaid,
      newPaymentStatus,
      newStatus,
      reference || current.payment_reference || '',
      method || current.payment_method,
      req.params.id
    ]);

    if (abono > 0) {
      await run(`
        INSERT INTO payments (appointment_id, amount, method, reference, proof_url)
        VALUES ($1, $2, $3, $4, $5)
      `, [
        req.params.id,
        abono,
        method || current.payment_method,
        reference || '',
        current.payment_proof || null
      ]);
    }

    const userSubs = await all(
      'SELECT * FROM push_subscriptions WHERE user_id = $1',
      [current.user_id]
    );

    const saldo = Math.max(0, total - finalPaid);

    await sendPush(userSubs, {
      title: isFull ? '✅ Pago recibido — EM NAILS' : '💵 Abono recibido — EM NAILS',
      body: isFull
        ? `Confirmamos tu pago total de $${total.toFixed(2)} por ${current.service_name}. ¡Gracias!`
        : `Recibimos un abono de $${abono.toFixed(2)}. Saldo pendiente: $${saldo.toFixed(2)}.`,
      urgent: isFull,
      url: '/'
    });

    res.json({
      success: true,
      amount_paid: finalPaid,
      balance_due: saldo,
      payment_status: newPaymentStatus,
      status: newStatus
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ================= DASHBOARD ADMIN FINANCIERO =================
app.get('/api/admin/dashboard', async (req, res) => {
  try {
    const { period = 'month', from, to, status, payment_status } = req.query;
    const params = [];
    const where = [];
    let dateCondition = '';

    if (from && to) {
      params.push(from, to);
      dateCondition = `a.appointment_date BETWEEN $${params.length - 1} AND $${params.length}`;
    } else if (period === 'week') {
      dateCondition = `a.appointment_date >= CURRENT_DATE - INTERVAL '7 days'`;
    } else if (period === 'month') {
      dateCondition = `a.appointment_date >= date_trunc('month', CURRENT_DATE)`;
    } else if (period === 'year') {
      dateCondition = `a.appointment_date >= date_trunc('year', CURRENT_DATE)`;
    }

    if (dateCondition) where.push(dateCondition);
    if (status && status !== 'all') {
      params.push(status);
      where.push(`a.status = $${params.length}`);
    }
    if (payment_status && payment_status !== 'all') {
      params.push(payment_status);
      where.push(`COALESCE(a.payment_status, 'pendiente') = $${params.length}`);
    }

    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';

    const appointments = await all(`
      SELECT a.*, s.name as service_name, s.price as base_price, u.name as client_name,
        COALESCE(a.actual_amount, GREATEST(0, COALESCE(a.expected_amount, s.price) - COALESCE(a.discount_amount,0))) AS total_amount,
        GREATEST(0, COALESCE(a.actual_amount, GREATEST(0, COALESCE(a.expected_amount, s.price) - COALESCE(a.discount_amount,0))) - COALESCE(a.amount_paid,0)) AS balance_due
      FROM appointments a
      JOIN services s ON a.service_id = s.id
      JOIN users u ON a.user_id = u.id
      ${whereSql}
      ORDER BY a.appointment_date DESC, a.start_time ASC
    `, params);

    const kpisRow = await get(`
      SELECT
        COUNT(*)::int as total,
        COUNT(*) FILTER (WHERE a.status = 'pendiente')::int as pendientes,
        COUNT(*) FILTER (WHERE a.status = 'confirmada')::int as confirmadas,
        COUNT(*) FILTER (WHERE a.status = 'completada')::int as completadas,
        COUNT(*) FILTER (WHERE a.status = 'cancelada')::int as canceladas,
        COALESCE(SUM(CASE WHEN a.status != 'cancelada' THEN COALESCE(a.expected_amount, s.price) ELSE 0 END), 0)::float as planteado,
        COALESCE(SUM(CASE WHEN a.status != 'cancelada' THEN COALESCE(a.amount_paid,0) ELSE 0 END), 0)::float as recaudado,
        COALESCE(SUM(CASE WHEN a.status != 'cancelada'
          THEN GREATEST(0, COALESCE(a.actual_amount, COALESCE(a.expected_amount, s.price) - COALESCE(a.discount_amount,0)) - COALESCE(a.amount_paid,0))
          ELSE 0 END), 0)::float as por_cobrar,
        COALESCE(SUM(CASE WHEN a.status != 'cancelada' THEN COALESCE(a.discount_amount,0) ELSE 0 END), 0)::float as descuentos
      FROM appointments a
      JOIN services s ON a.service_id = s.id
      ${whereSql}
    `, params);

    res.json({ kpis: kpisRow, appointments });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ================= ICS CALENDAR =================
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

// ================= PAGOS =================
app.post('/api/appointments/:id/pay', async (req, res) => {
  const { imageBase64, payment_reference } = req.body;

  try {
    await run(`
      UPDATE appointments
      SET payment_proof = $1, payment_status = 'en_revision',
          payment_reference = COALESCE($2, payment_reference)
      WHERE id = $3
    `, [imageBase64, payment_reference || null, req.params.id]);

    const info = await get(`
      SELECT u.name AS client_name, s.name AS service_name,
             a.appointment_date, a.start_time, a.payment_reference
      FROM appointments a
      JOIN users u ON a.user_id = u.id
      JOIN services s ON a.service_id = s.id
      WHERE a.id = $1
    `, [req.params.id]);

    const refText = payment_reference || (info && info.payment_reference) || '';

    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
    await sendPush(adminSubs, {
      title: '💰 Comprobante recibido — EM NAILS',
      body: `${info ? info.client_name : 'Una clienta'} subió comprobante de ${info ? info.service_name : 'servicio'}${refText ? ' (Ref: ' + refText + ')' : ''}.`,
      urgent: true,
      url: `/admin.html?appointment=${req.params.id}`,
      tag: 'proof-' + req.params.id
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/appointments/:id/cash', async (req, res) => {
  try {
    await run(
      `UPDATE appointments SET payment_status = 'efectivo_pendiente' WHERE id = $1`,
      [req.params.id]
    );

    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
    await sendPush(adminSubs, {
      title: '💵 Pago en efectivo anunciado',
      body: 'Una clienta indicó que pagará en efectivo en el salón.',
      urgent: true,
      url: `/admin.html?appointment=${req.params.id}`
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ================= PUSH ADMIN / COBROS =================
app.get('/api/push/admin-status', async (req, res) => {
  const subs = await all('SELECT id, endpoint FROM push_subscriptions WHERE user_id IS NULL');
  res.json({ count: subs.length, subscriptions: subs.map(s => s.id) });
});

app.post('/api/push/test', async (req, res) => {
  try {
    const adminSubs = await all('SELECT * FROM push_subscriptions WHERE user_id IS NULL');
    if (!adminSubs.length) {
      return res.status(400).json({
        error: 'No hay suscripciones de administrador guardadas. Pulsa primero "Activar notificaciones".'
      });
    }
    const result = await sendPush(adminSubs, {
      title: '🔔 Prueba de notificación — EM NAILS',
      body: 'Si ves este mensaje, las notificaciones push del administrador están funcionando correctamente.',
      urgent: true,
      url: '/admin.html'
    });
    res.json({ success: true, ...result, subscriptions: adminSubs.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/charge-all', async (req, res) => {
  try {
    const debtors = await all(`
      SELECT DISTINCT user_id FROM appointments
      WHERE status != 'cancelada'
        AND COALESCE(amount_paid,0) < COALESCE(actual_amount, COALESCE(expected_amount,0) - COALESCE(discount_amount,0))
    `);

    if (!debtors.length) {
      return res.json({ success: true, message: 'No hay deudores pendientes.' });
    }

    const userIds = debtors.map(d => d.user_id);
    const subs = await all(
      'SELECT * FROM push_subscriptions WHERE user_id = ANY($1::int[])',
      [userIds]
    );

    const result = await sendPush(subs, {
      title: 'EM NAILS — Recordatorio de pago',
      body: 'Hola. Te recordamos que tienes un saldo pendiente por tu servicio en EM NAILS. Para seguir ofreciéndote una atención impecable, te invitamos a ponerte al día. Gracias.',
      url: '/'
    });

    res.json({ success: true, message: `Recordatorio enviado a ${result.sent} dispositivo(s).` });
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
