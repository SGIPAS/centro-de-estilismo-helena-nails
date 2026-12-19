// database.js
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 3,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Error inesperado en el pool de PostgreSQL:', err);
});

const run = async (text, params) => {
  const res = await pool.query(text, params);
  return { lastID: res.rows[0] ? res.rows[0].id : undefined, changes: res.rowCount };
};

const get = async (text, params) => {
  const res = await pool.query(text, params);
  return res.rows[0];
};

const all = async (text, params) => {
  const res = await pool.query(text, params);
  return res.rows;
};

async function initDB() {
  try {
    await pool.query('SELECT 1');
    console.log('Conexión a Supabase exitosa.');
  } catch (err) {
    console.error('FALLO al conectar a Supabase:', err.message);
    throw err;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE,
      role TEXT DEFAULT 'cliente',
      phone TEXT,
      subscription TEXT
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS services (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      category TEXT CHECK(category IN ('manicure', 'estilismo', 'otros'))
    )
  `);

  // Imagen referencial del servicio (URL pública)
  await pool.query(`ALTER TABLE services ADD COLUMN IF NOT EXISTS image_url TEXT`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS appointments (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      service_id INTEGER NOT NULL REFERENCES services(id),
      appointment_date DATE NOT NULL,
      start_time TIME NOT NULL,
      status TEXT DEFAULT 'pendiente' CHECK(status IN ('pendiente', 'confirmada', 'completada', 'cancelada')),
      notes TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      endpoint TEXT UNIQUE NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL
    )
  `);

  await pool.query(`ALTER TABLE push_subscriptions ALTER COLUMN user_id DROP NOT NULL`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      opening_hour TIME DEFAULT '08:00',
      closing_hour TIME DEFAULT '18:00',
      payment_info TEXT,
      admin_password_hash TEXT,
      CONSTRAINT only_one_row CHECK (id = 1)
    )
  `);

  await pool.query(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS admin_password_hash TEXT`);
  await pool.query(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS opening_hour TIME DEFAULT '08:00'`);
  await pool.query(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS closing_hour TIME DEFAULT '18:00'`);
  await pool.query(`INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);

  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'pendiente'`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'pago_movil'`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_proof TEXT`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS expected_amount REAL`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS discount_amount REAL DEFAULT 0`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS actual_amount REAL`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS admin_notes TEXT`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMP`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_reference TEXT`);
  await pool.query(`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS amount_paid REAL DEFAULT 0`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      method TEXT,
      reference TEXT,
      proof_url TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    UPDATE appointments a
    SET expected_amount = s.price
    FROM services s
    WHERE a.service_id = s.id AND a.expected_amount IS NULL
  `);

  await pool.query(`
    UPDATE appointments
    SET actual_amount = GREATEST(0, COALESCE(expected_amount, 0) - COALESCE(discount_amount, 0))
    WHERE actual_amount IS NULL
  `);

  await pool.query(`
    UPDATE appointments
    SET amount_paid = COALESCE(actual_amount, expected_amount, 0)
    WHERE payment_status = 'pagado' AND COALESCE(amount_paid, 0) = 0
  `);

  console.log('Tablas verificadas/creadas correctamente para EM NAILS.');
}

module.exports = { pool, run, get, all, initDB };