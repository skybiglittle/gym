const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
});

// Neon suspende conexiones inactivas; evitamos que eso tumbe el servidor.
pool.on('error', (err) => console.error('Error en conexión inactiva:', err.message));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS exercises (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  muscle_group TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS exercises_global_name
  ON exercises(name) WHERE user_id IS NULL;

CREATE TABLE IF NOT EXISTS routines (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  is_suggested BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS routine_exercises (
  id SERIAL PRIMARY KEY,
  routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  target_sets INTEGER NOT NULL DEFAULT 3,
  target_reps TEXT NOT NULL DEFAULT '8-12'
);

CREATE TABLE IF NOT EXISTS workout_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  routine_id INTEGER REFERENCES routines(id) ON DELETE SET NULL,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workout_logs_user_ex ON workout_logs(user_id, exercise_id, performed_at DESC);

CREATE TABLE IF NOT EXISTS log_sets (
  id SERIAL PRIMARY KEY,
  log_id INTEGER NOT NULL REFERENCES workout_logs(id) ON DELETE CASCADE,
  set_number INTEGER NOT NULL,
  reps INTEGER NOT NULL,
  weight_kg NUMERIC(6,2) NOT NULL DEFAULT 0
);
`;

const EXERCISES = {
  Pecho: [
    'Press de banca', 'Press de banca inclinado', 'Press de banca declinado',
    'Press con mancuernas', 'Press inclinado con mancuernas', 'Aperturas con mancuernas',
    'Cruce de poleas', 'Fondos en paralelas', 'Peck deck',
  ],
  Espalda: [
    'Dominadas', 'Jalón al pecho', 'Remo con barra', 'Remo con mancuerna',
    'Remo en polea baja', 'Peso muerto', 'Remo en máquina', 'Pull-over en polea',
  ],
  Hombro: [
    'Press militar', 'Press de hombros con mancuernas', 'Elevaciones laterales',
    'Elevaciones frontales', 'Pájaros', 'Face pull', 'Remo al mentón',
  ],
  'Bíceps': ['Curl con barra', 'Curl con mancuernas', 'Curl martillo', 'Curl predicador', 'Curl en polea'],
  'Tríceps': ['Press francés', 'Extensión de tríceps en polea', 'Fondos en banco', 'Patada de tríceps', 'Press cerrado'],
  Piernas: [
    'Sentadilla', 'Prensa de piernas', 'Peso muerto rumano', 'Zancadas',
    'Extensión de cuádriceps', 'Curl femoral', 'Elevación de talones', 'Hip thrust',
    'Sentadilla búlgara', 'Sentadilla goblet',
  ],
  Core: ['Plancha', 'Crunch abdominal', 'Elevación de piernas', 'Rueda abdominal', 'Russian twist'],
};

// [nombre del ejercicio, series, repeticiones]
const SUGGESTED = [
  {
    name: 'Full body (3 días/semana)',
    description: 'Todo el cuerpo en cada sesión. Ideal para empezar o si entrenas 3 días.',
    items: [
      ['Sentadilla', 3, '8-10'], ['Press de banca', 3, '8-10'], ['Remo con barra', 3, '8-10'],
      ['Press militar', 3, '8-10'], ['Curl con barra', 2, '10-12'], ['Press francés', 2, '10-12'],
      ['Plancha', 3, '45 s'],
    ],
  },
  {
    name: 'Empuje (Push)',
    description: 'Pecho, hombro y tríceps. Primer día de un Push/Pull/Legs.',
    items: [
      ['Press de banca', 4, '6-8'], ['Press inclinado con mancuernas', 3, '8-10'],
      ['Press militar', 3, '8-10'], ['Elevaciones laterales', 3, '12-15'],
      ['Extensión de tríceps en polea', 3, '10-12'], ['Fondos en paralelas', 3, '8-12'],
    ],
  },
  {
    name: 'Tirón (Pull)',
    description: 'Espalda y bíceps. Segundo día de un Push/Pull/Legs.',
    items: [
      ['Dominadas', 4, '6-10'], ['Remo con barra', 4, '8-10'], ['Jalón al pecho', 3, '10-12'],
      ['Remo en polea baja', 3, '10-12'], ['Face pull', 3, '12-15'], ['Curl con barra', 3, '8-10'],
      ['Curl martillo', 3, '10-12'],
    ],
  },
  {
    name: 'Pierna (Legs)',
    description: 'Cuádriceps, femoral, glúteo y gemelo. Tercer día de un Push/Pull/Legs.',
    items: [
      ['Sentadilla', 4, '6-8'], ['Peso muerto rumano', 3, '8-10'], ['Prensa de piernas', 3, '10-12'],
      ['Curl femoral', 3, '10-12'], ['Extensión de cuádriceps', 3, '12-15'],
      ['Elevación de talones', 4, '12-15'],
    ],
  },
  {
    name: 'Torso (Torso/Pierna)',
    description: 'Día de tronco superior completo. Combínalo con el día de Pierna.',
    items: [
      ['Press de banca', 4, '6-8'], ['Remo con barra', 4, '6-8'], ['Press militar', 3, '8-10'],
      ['Jalón al pecho', 3, '10-12'], ['Curl con mancuernas', 2, '10-12'], ['Press francés', 2, '10-12'],
    ],
  },
];

async function initDb() {
  await pool.query(SCHEMA);

  // Ejercicios globales (se insertan solo los que falten)
  for (const [group, names] of Object.entries(EXERCISES)) {
    for (const name of names) {
      await pool.query(
        `INSERT INTO exercises (name, muscle_group, user_id) VALUES ($1, $2, NULL)
         ON CONFLICT (name) WHERE user_id IS NULL DO NOTHING`,
        [name, group]
      );
    }
  }

  // Rutinas sugeridas (solo se crean si no existen)
  for (const r of SUGGESTED) {
    const exists = await pool.query(
      'SELECT id FROM routines WHERE is_suggested = true AND name = $1',
      [r.name]
    );
    if (exists.rowCount) continue;
    const created = await pool.query(
      'INSERT INTO routines (user_id, name, description, is_suggested) VALUES (NULL, $1, $2, true) RETURNING id',
      [r.name, r.description]
    );
    const routineId = created.rows[0].id;
    let pos = 1;
    for (const [exName, sets, reps] of r.items) {
      const ex = await pool.query('SELECT id FROM exercises WHERE name = $1 AND user_id IS NULL', [exName]);
      if (!ex.rowCount) continue;
      await pool.query(
        `INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps)
         VALUES ($1, $2, $3, $4, $5)`,
        [routineId, ex.rows[0].id, pos++, sets, reps]
      );
    }
  }
}

module.exports = { pool, initDb };
