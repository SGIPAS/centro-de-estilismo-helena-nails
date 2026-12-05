// Reemplazo en database.js
await pool.query(`
  CREATE TABLE IF NOT EXISTS services (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,          -- Ej: "Manicure Acrílico", "Corte de Dama"
    description TEXT,
    price REAL NOT NULL,
    duration_minutes INTEGER NOT NULL, -- Vital para el calendario
    category TEXT                -- 'manicure' o 'estilismo'
  )
`);

await pool.query(`
  CREATE TABLE IF NOT EXISTS appointments (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    service_id INTEGER NOT NULL REFERENCES services(id),
    appointment_date DATE NOT NULL,
    start_time TIME NOT NULL,
    status TEXT DEFAULT 'pendiente', -- pendiente, confirmada, completada, cancelada
    notes TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )
`);
