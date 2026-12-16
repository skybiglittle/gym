require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, initDb } = require('./db');

const isProd = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
let JWT_SECRET = process.env.JWT_SECRET;

if (!process.env.DATABASE_URL) {
  console.error('Falta la variable DATABASE_URL (cadena de conexión de Neon).');
  process.exit(1);
}
if (!JWT_SECRET) {
  if (isProd) {
    console.error('Falta la variable JWT_SECRET.');
    process.exit(1);
  }
  JWT_SECRET = 'solo-para-desarrollo-local';
  console.warn('Aviso: usando JWT_SECRET de desarrollo.');
}

const app = express();
app.set('trust proxy', 1); // Render va detrás de un proxy
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, file) => {
      if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
      if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json');
    },
  })
);

// ---------- Utilidades ----------
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: 'Error del servidor. Inténtalo de nuevo.' });
  });

function setSession(res, user) {
  const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

function auth(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Tu sesión ha caducado. Inicia sesión de nuevo.' });
  }
}

// ---------- Autenticación ----------
app.post('/api/register', wrap(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({ error: 'El usuario debe tener 3-30 caracteres: letras, números o _.' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'La contraseña debe tener al menos 4 caracteres.' });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username',
      [username, hash]
    );
    setSession(res, rows[0]);
    res.json({ username: rows[0].username });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Ese nombre de usuario ya existe.' });
    throw err;
  }
}));

app.post('/api/login', wrap(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  setSession(res, user);
  res.json({ username: user.username });
}));

app.post('/api/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json({ username: req.user.username }));

// ---------- Ejercicios ----------
app.get('/api/exercises', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, name, muscle_group, (user_id IS NOT NULL) AS custom
     FROM exercises WHERE user_id IS NULL OR user_id = $1
     ORDER BY muscle_group, name`,
    [req.user.id]
  );
  res.json(rows);
}));

app.post('/api/exercises', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const group = String(req.body.muscle_group || '').trim();
  const groups = ['Pecho', 'Espalda', 'Hombro', 'Bíceps', 'Tríceps', 'Piernas', 'Core'];
  if (!name) return res.status(400).json({ error: 'Escribe un nombre para el ejercicio.' });
  if (!groups.includes(group)) return res.status(400).json({ error: 'Elige un grupo muscular.' });
  const { rows } = await pool.query(
    'INSERT INTO exercises (name, muscle_group, user_id) VALUES ($1, $2, $3) RETURNING id, name, muscle_group, true AS custom',
    [name, group, req.user.id]
  );
  res.json(rows[0]);
}));

// Últimas sesiones de un ejercicio
app.get('/api/exercises/:id/history', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.id, l.performed_at,
            json_agg(json_build_object('reps', s.reps, 'weight', s.weight_kg::float) ORDER BY s.set_number) AS sets
     FROM workout_logs l JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1 AND l.exercise_id = $2
     GROUP BY l.id ORDER BY l.performed_at DESC LIMIT 5`,
    [req.user.id, Number(req.params.id)]
  );
  res.json(rows);
}));


 // ---------- Registro de entrenamientos ----------
app.post('/api/logs', auth, wrap(async (req, res) => {
  const exerciseId = Number(req.body.exercise_id);
  const routineId = req.body.routine_id ? Number(req.body.routine_id) : null;
  const sets = Array.isArray(req.body.sets) ? req.body.sets : [];

  const clean = sets
    .map((s) => ({
      reps: parseInt(s.reps, 10),
      weight: parseFloat(String(s.weight).replace(',', '.')) || 0
    }))
    .filter((s) =>
      Number.isInteger(s.reps) &&
      s.reps > 0 &&
      s.reps <= 1000 &&
      s.weight >= 0 &&
      s.weight <= 2000
    );

  if (!clean.length) {
    return res.status(400).json({
      error: 'Añade al menos una serie con repeticiones.'
    });
  }

  const ex = await pool.query(
    'SELECT id FROM exercises WHERE id = $1 AND (user_id IS NULL OR user_id = $2)',
    [exerciseId, req.user.id]
  );

  if (!ex.rowCount) {
    return res.status(404).json({ error: 'Ejercicio no encontrado.' });
  }

  // 1. Consultar todo el historial anterior del ejercicio.
  const previous = await pool.query(
    `SELECT l.id AS log_id,
            s.reps,
            s.weight_kg::float AS weight
     FROM workout_logs l
     JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1 AND l.exercise_id = $2`,
    [req.user.id, exerciseId]
  );

  let previousMaxWeight = 0;
  let previousMaxVolume = 0;

  const previousMaxRepsByWeight = new Map();
  const previousVolumeBySession = new Map();

  for (const row of previous.rows) {
    const weight = Number(row.weight);
    const reps = Number(row.reps);
    const key = weight.toFixed(2);

    // Mayor peso levantado anteriormente.
    previousMaxWeight = Math.max(previousMaxWeight, weight);

    // Mayor número de repeticiones con cada peso.
    const oldReps = previousMaxRepsByWeight.get(key) || 0;
    previousMaxRepsByWeight.set(key, Math.max(oldReps, reps));

    // Sumar el volumen de cada sesión.
    const volume = (previousVolumeBySession.get(row.log_id) || 0)
      + weight * reps;

    previousVolumeBySession.set(row.log_id, volume);
  }

  for (const volume of previousVolumeBySession.values()) {
    previousMaxVolume = Math.max(previousMaxVolume, volume);
  }

  // 2. Calcular las marcas del entrenamiento actual.
  const currentMaxWeight = Math.max(...clean.map((s) => s.weight));

  const currentVolume = clean.reduce(
    (total, s) => total + s.weight * s.reps,
    0
  );

  // 3. Comprobar si hemos superado alguna marca.
  const newWeightRecord = currentMaxWeight > previousMaxWeight;

  const newRepsRecord = clean.some((s) => {
    const key = s.weight.toFixed(2);
    const oldReps = previousMaxRepsByWeight.get(key) || 0;
    return s.reps > oldReps;
  });

  const newVolumeRecord =
    currentVolume > 0 && currentVolume > previousMaxVolume;

  // 4. Guardar el entrenamiento y sus series.
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const log = await client.query(
      'INSERT INTO workout_logs (user_id, exercise_id, routine_id) VALUES ($1, $2, $3) RETURNING id',
      [req.user.id, exerciseId, routineId]
    );

    let n = 1;

    for (const s of clean) {
      await client.query(
        'INSERT INTO log_sets (log_id, set_number, reps, weight_kg) VALUES ($1, $2, $3, $4)',
        [log.rows[0].id, n++, s.reps, s.weight]
      );
    }

    await client.query('COMMIT');

    // 5. Devolver los récords al frontend.
    res.json({
      ok: true,
      sets: clean.length,
      records: {
        weight: newWeightRecord,
        reps: newRepsRecord,
        volume: newVolumeRecord
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));


 // ---------- Mis récords ----------
app.get('/api/records', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT
       e.id AS exercise_id,
       e.name,
       e.muscle_group,
       l.id AS log_id,
       l.performed_at,
       s.reps,
       s.weight_kg::float AS weight
     FROM workout_logs l
     JOIN exercises e ON e.id = l.exercise_id
     JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1
     ORDER BY l.performed_at DESC`,
    [req.user.id]
  );

  const records = new Map();

  for (const row of rows) {
    if (!records.has(row.exercise_id)) {
      records.set(row.exercise_id, {
        exercise_id: row.exercise_id,
        name: row.name,
        muscle_group: row.muscle_group,
        maxWeight: 0,
        maxWeightDate: null,
        repsByWeight: new Map(),
        sessions: new Map(),
        maxVolume: 0,
        maxVolumeDate: null
      });
    }

    const record = records.get(row.exercise_id);
    const weight = Number(row.weight);
    const reps = Number(row.reps);
    const date = row.performed_at;

    // Récord de peso máximo.
    if (weight > record.maxWeight) {
      record.maxWeight = weight;
      record.maxWeightDate = date;
    }

    // Récord de repeticiones para cada peso.
    const key = weight.toFixed(2);
    const previousReps = record.repsByWeight.get(key);

    if (!previousReps || reps > previousReps.reps) {
      record.repsByWeight.set(key, {
        weight,
        reps,
        date
      });
    }

    // Volumen total de cada sesión.
    const session = record.sessions.get(row.log_id) || {
      volume: 0,
      date
    };

    session.volume += weight * reps;
    record.sessions.set(row.log_id, session);
  }

  // Buscar la sesión con mayor volumen de cada ejercicio.
  for (const record of records.values()) {
    for (const session of record.sessions.values()) {
      if (session.volume > record.maxVolume) {
        record.maxVolume = session.volume;
        record.maxVolumeDate = session.date;
      }
    }
  }

  const result = [...records.values()].map((record) => ({
    exercise_id: record.exercise_id,
    name: record.name,
    muscle_group: record.muscle_group,
    maxWeight: record.maxWeight,
    maxWeightDate: record.maxWeightDate,
    repsByWeight: [...record.repsByWeight.values()]
      .sort((a, b) => a.weight - b.weight),
    maxVolume: Math.round(record.maxVolume * 100) / 100,
    maxVolumeDate: record.maxVolumeDate
  }));

  res.json(result);
}));

// Historial general (últimos 60 registros)
app.get('/api/history', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.id, l.performed_at, e.name, e.muscle_group,
            json_agg(json_build_object('reps', s.reps, 'weight', s.weight_kg::float) ORDER BY s.set_number) AS sets
     FROM workout_logs l
     JOIN exercises e ON e.id = l.exercise_id
     JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1
     GROUP BY l.id, e.name, e.muscle_group
     ORDER BY l.performed_at DESC LIMIT 60`,
    [req.user.id]
  );
  res.json(rows);
}));

app.delete('/api/logs/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM workout_logs WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

// ---------- Rutinas ----------
const ROUTINE_SELECT = `
  SELECT r.id, r.name, r.description,
    COALESCE((
      SELECT json_agg(json_build_object(
        'exercise_id', e.id, 'name', e.name, 'muscle_group', e.muscle_group,
        'target_sets', re.target_sets, 'target_reps', re.target_reps
      ) ORDER BY re.position)
      FROM routine_exercises re JOIN exercises e ON e.id = re.exercise_id
      WHERE re.routine_id = r.id
    ), '[]'::json) AS exercises
  FROM routines r`;

app.get('/api/routines', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(`${ROUTINE_SELECT} WHERE r.user_id = $1 ORDER BY r.id DESC`, [req.user.id]);
  res.json(rows);
}));

app.get('/api/routines/suggested', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(`${ROUTINE_SELECT} WHERE r.is_suggested = true ORDER BY r.id`);
  res.json(rows);
}));

async function insertRoutineItems(client, routineId, userId, items) {
  let pos = 1;
  for (const it of items) {
    const ex = await client.query(
      'SELECT id FROM exercises WHERE id = $1 AND (user_id IS NULL OR user_id = $2)',
      [Number(it.exercise_id), userId]
    );
    if (!ex.rowCount) continue;
    const sets = Math.min(Math.max(parseInt(it.target_sets, 10) || 3, 1), 20);
    const reps = String(it.target_reps || '8-12').slice(0, 20);
    await client.query(
      `INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps)
       VALUES ($1, $2, $3, $4, $5)`,
      [routineId, ex.rows[0].id, pos++, sets, reps]
    );
  }
  return pos - 1;
}

app.post('/api/routines', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const items = Array.isArray(req.body.exercises) ? req.body.exercises : [];
  if (!name) return res.status(400).json({ error: 'Ponle un nombre a la rutina.' });
  if (!items.length) return res.status(400).json({ error: 'Elige al menos un ejercicio.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query('INSERT INTO routines (user_id, name) VALUES ($1, $2) RETURNING id', [req.user.id, name]);
    await insertRoutineItems(client, r.rows[0].id, req.user.id, items);
    await client.query('COMMIT');
    res.json({ id: r.rows[0].id });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.put('/api/routines/:id', auth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim().slice(0, 80);
  const items = Array.isArray(req.body.exercises) ? req.body.exercises : [];
  if (!name) return res.status(400).json({ error: 'Ponle un nombre a la rutina.' });
  if (!items.length) return res.status(400).json({ error: 'Elige al menos un ejercicio.' });

  const own = await pool.query('SELECT id FROM routines WHERE id = $1 AND user_id = $2', [id, req.user.id]);
  if (!own.rowCount) return res.status(404).json({ error: 'Rutina no encontrada.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE routines SET name = $1 WHERE id = $2', [name, id]);
    await client.query('DELETE FROM routine_exercises WHERE routine_id = $1', [id]);
    const n = await insertRoutineItems(client, id, req.user.id, items);
    if (!n) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Elige al menos un ejercicio válido.' });
    }
    await client.query('COMMIT');
    res.json({ id });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.post('/api/routines/:id/copy', auth, wrap(async (req, res) => {
  const src = await pool.query('SELECT id, name, description FROM routines WHERE id = $1 AND is_suggested = true', [
    Number(req.params.id),
  ]);
  if (!src.rowCount) return res.status(404).json({ error: 'Rutina sugerida no encontrada.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      'INSERT INTO routines (user_id, name, description) VALUES ($1, $2, $3) RETURNING id',
      [req.user.id, src.rows[0].name, src.rows[0].description]
    );
    await client.query(
      `INSERT INTO routine_exercises (routine_id, exercise_id, position, target_sets, target_reps)
       SELECT $1, exercise_id, position, target_sets, target_reps FROM routine_exercises WHERE routine_id = $2`,
      [r.rows[0].id, src.rows[0].id]
    );
    await client.query('COMMIT');
    res.json({ id: r.rows[0].id });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

app.delete('/api/routines/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM routines WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

// Comprobación de salud para Render
app.get('/health', (req, res) => res.send('ok'));

// ---------- Arranque ----------
initDb()
  .then(() => app.listen(PORT, () => console.log(`Servidor listo en el puerto ${PORT}`)))
  .catch((err) => {
    console.error('No se pudo preparar la base de datos:', err.message);
    process.exit(1);
  });
