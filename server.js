require('dotenv').config();
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool, initDb, SUBGROUPS } = require('./db');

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
const GROUPS = ['Pecho', 'Espalda', 'Hombro', 'Bíceps', 'Tríceps', 'Piernas', 'Core', 'Cardio'];
// reps: repeticiones y kg · time: segundos (+ kg extra) · cardio: minutos (+ km) · assisted: reps y kg de ayuda
const KINDS = ['reps', 'time', 'cardio', 'assisted'];
// Límites razonables de cada campo según el tipo
const LIMITS = { reps: 1000, assisted: 1000, time: 7200, cardio: 1440 };

app.get('/api/exercises', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, name, muscle_group, subgroup, kind, (user_id IS NOT NULL) AS custom,
            (SELECT MAX(performed_at) FROM workout_logs l WHERE l.exercise_id = exercises.id AND l.user_id = $1) AS last_used
     FROM exercises WHERE user_id IS NULL OR user_id = $1
     ORDER BY muscle_group, name`,
    [req.user.id]
  );
  res.json(rows);
}));

app.post('/api/exercises', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  const group = String(req.body.muscle_group || '').trim();
  const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'reps';
  if (!name) return res.status(400).json({ error: 'Escribe un nombre para el ejercicio.' });
  if (!GROUPS.includes(group)) return res.status(400).json({ error: 'Elige un grupo muscular.' });
  const subgroup = (SUBGROUPS[group] || []).includes(req.body.subgroup) ? req.body.subgroup : null;
  const { rows } = await pool.query(
    `INSERT INTO exercises (name, muscle_group, user_id, kind, subgroup) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, muscle_group, subgroup, kind, true AS custom`,
    [name, group, req.user.id, kind, subgroup]
  );
  res.json(rows[0]);
}));

// Cambiar el tipo y/o el subgrupo de un ejercicio propio
app.put('/api/exercises/:id', auth, wrap(async (req, res) => {
  const cur = await pool.query('SELECT id, muscle_group, kind, subgroup FROM exercises WHERE id = $1 AND user_id = $2', [
    Number(req.params.id), req.user.id,
  ]);
  if (!cur.rowCount) return res.status(404).json({ error: 'Solo puedes modificar tus propios ejercicios.' });
  const row = cur.rows[0];
  let kind = row.kind, subgroup = row.subgroup;
  if (req.body.kind !== undefined) {
    if (!KINDS.includes(req.body.kind)) return res.status(400).json({ error: 'Tipo de ejercicio no válido.' });
    kind = req.body.kind;
  }
  if (req.body.subgroup !== undefined) {
    const v = req.body.subgroup || null;
    if (v !== null && !(SUBGROUPS[row.muscle_group] || []).includes(v)) return res.status(400).json({ error: 'Subgrupo no válido para ese grupo.' });
    subgroup = v;
  }
  const { rows } = await pool.query(
    `UPDATE exercises SET kind = $1, subgroup = $2 WHERE id = $3
     RETURNING id, name, muscle_group, subgroup, kind, true AS custom`,
    [kind, subgroup, row.id]
  );
  res.json(rows[0]);
}));

// Últimas sesiones de un ejercicio
app.get('/api/exercises/:id/history', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.id, l.performed_at,
            json_agg(json_build_object('reps', s.reps, 'weight', s.weight_kg::float, 'warmup', s.warmup, 'rir', s.rir) ORDER BY s.set_number) AS sets
     FROM workout_logs l JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1 AND l.exercise_id = $2
     GROUP BY l.id ORDER BY l.performed_at DESC LIMIT 5`,
    [req.user.id, Number(req.params.id)]
  );
  res.json(rows);
}));

// Limpia y valida las series que llegan del navegador
function cleanSets(sets, kind = 'reps') {
  const maxReps = LIMITS[kind] || 1000;
  return (Array.isArray(sets) ? sets : [])
    .map((s) => ({
      reps: parseInt(s.reps, 10),
      weight: parseFloat(String(s.weight).replace(',', '.')) || 0,
      warmup: s.warmup === true && (kind === 'reps' || kind === 'assisted'), // solo tiene sentido en fuerza
      rir: Number.isInteger(parseInt(s.rir, 10)) && parseInt(s.rir, 10) >= 0 && parseInt(s.rir, 10) <= 10 && s.warmup !== true && (kind === 'reps' || kind === 'assisted') ? parseInt(s.rir, 10) : null,
    }))
    .filter((s) => Number.isInteger(s.reps) && s.reps > 0 && s.reps <= maxReps && s.weight >= 0 && s.weight <= 2000);
}


// ---------- Peso corporal: utilidades ----------
const dayNum = (iso) => Math.floor(Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z') / 86400000);

async function getBodyWeights(userId) {
  const { rows } = await pool.query('SELECT day::text AS day, kg::float AS kg FROM body_weight WHERE user_id = $1 ORDER BY day', [userId]);
  return rows.map((r) => ({ n: dayNum(r.day), kg: r.kg }));
}

// Peso corporal registrado más cercano a una fecha (null si nunca has apuntado el peso)
function nearestBw(list, date) {
  if (!list.length) return null;
  const n = dayNum(new Date(date).toISOString());
  let best = list[0];
  for (const b of list) if (Math.abs(b.n - n) < Math.abs(best.n - n)) best = b;
  return best.kg;
}

// SQL: peso corporal más cercano a cada registro (solo se usa en ejercicios asistidos)
const BW_LATERAL = `LEFT JOIN LATERAL (
    SELECT b.kg FROM body_weight b
    WHERE e.kind = 'assisted' AND b.user_id = l.user_id
    ORDER BY ABS(b.day - (l.performed_at AT TIME ZONE 'UTC')::date), b.day
    LIMIT 1
  ) bw ON true`;
// SQL: carga real de cada serie. Con ayuda = peso corporal − ayuda. Tiempo y cardio no tienen carga.
const LOAD_SQL = `(CASE WHEN e.kind = 'assisted' THEN GREATEST(bw.kg - s.weight_kg, 0)
                        WHEN e.kind = 'reps' THEN s.weight_kg END)`;

// ---------- Registro de entrenamientos ----------
app.post('/api/logs', auth, wrap(async (req, res) => {
  const exerciseId = Number(req.body.exercise_id);
  const routineId = req.body.routine_id ? Number(req.body.routine_id) : null;

  const ex = await pool.query(
    'SELECT id, kind FROM exercises WHERE id = $1 AND (user_id IS NULL OR user_id = $2)',
    [exerciseId, req.user.id]
  );
  if (!ex.rowCount) return res.status(404).json({ error: 'Ejercicio no encontrado.' });
  const kind = ex.rows[0].kind;

  const clean = cleanSets(req.body.sets, kind);
  if (!clean.length) return res.status(400).json({ error: 'Añade al menos una serie con repeticiones.' });

  // 1. Historial anterior del ejercicio (sin calentamientos)
  const previous = await pool.query(
    `SELECT l.id AS log_id, s.reps, s.weight_kg::float AS weight
     FROM workout_logs l JOIN log_sets s ON s.log_id = l.id
     WHERE l.user_id = $1 AND l.exercise_id = $2 AND NOT s.warmup`,
    [req.user.id, exerciseId]
  );

  // 2. Récords (según el tipo de ejercicio)
  const records = { weight: false, reps: false, volume: false, time: false, duration: false, distance: false, assist: false };
  const work = clean.filter((s) => !s.warmup);
  const hadBefore = previous.rowCount > 0;

  if (!work.length) {
    // solo calentamientos: no hay récords
  } else if (kind === 'reps' || kind === 'assisted') {
    let prevMaxWeight = 0, prevMaxVolume = 0, prevMinAssist = Infinity;
    const prevRepsByWeight = new Map();
    const volBySession = new Map();
    for (const row of previous.rows) {
      const w = Number(row.weight), r = Number(row.reps), key = w.toFixed(2);
      prevMaxWeight = Math.max(prevMaxWeight, w);
      prevMinAssist = Math.min(prevMinAssist, w);
      prevRepsByWeight.set(key, Math.max(prevRepsByWeight.get(key) || 0, r));
      volBySession.set(row.log_id, (volBySession.get(row.log_id) || 0) + w * r);
    }
    for (const v of volBySession.values()) prevMaxVolume = Math.max(prevMaxVolume, v);

    // Más repeticiones con el mismo peso (o con la misma ayuda)
    records.reps = work.some((s) => s.reps > (prevRepsByWeight.get(s.weight.toFixed(2)) || 0));
    if (kind === 'reps') {
      const curVolume = work.reduce((t, s) => t + s.weight * s.reps, 0);
      records.weight = Math.max(...work.map((s) => s.weight)) > prevMaxWeight;
      records.volume = curVolume > 0 && curVolume > prevMaxVolume;
    } else {
      // En asistidas mejorar es usar MENOS ayuda
      records.assist = hadBefore && Math.min(...work.map((s) => s.weight)) < prevMinAssist;
    }
  } else if (kind === 'time') {
    const prevBest = previous.rows.reduce((m, r) => Math.max(m, Number(r.reps)), 0);
    records.time = hadBefore && Math.max(...work.map((s) => s.reps)) > prevBest;
  } else if (kind === 'cardio') {
    const dur = new Map(), dist = new Map();
    for (const r of previous.rows) {
      dur.set(r.log_id, (dur.get(r.log_id) || 0) + Number(r.reps));
      dist.set(r.log_id, (dist.get(r.log_id) || 0) + Number(r.weight));
    }
    const prevDur = Math.max(0, ...dur.values()), prevDist = Math.max(0, ...dist.values());
    const curDur = work.reduce((t, s) => t + s.reps, 0), curDist = work.reduce((t, s) => t + s.weight, 0);
    records.duration = hadBefore && curDur > prevDur;
    records.distance = hadBefore && curDist > 0 && curDist > prevDist;
  }

  // 3. Guardar
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const log = await client.query(
      'INSERT INTO workout_logs (user_id, exercise_id, routine_id) VALUES ($1, $2, $3) RETURNING id',
      [req.user.id, exerciseId, routineId]
    );
    let n = 1;
    for (const s of clean) {
      await client.query('INSERT INTO log_sets (log_id, set_number, reps, weight_kg, warmup, rir) VALUES ($1, $2, $3, $4, $5, $6)', [
        log.rows[0].id, n++, s.reps, s.weight, s.warmup, s.rir,
      ]);
    }
    await client.query('COMMIT');
    res.json({ ok: true, sets: clean.length, kind, records });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// Editar las series de un registro ya guardado. Los récords se calculan siempre al leer
// (/records e /history), así que se recalculan solos con los datos corregidos.
app.put('/api/logs/:id', auth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const own = await pool.query(
    `SELECT e.kind FROM workout_logs l JOIN exercises e ON e.id = l.exercise_id
     WHERE l.id = $1 AND l.user_id = $2`,
    [id, req.user.id]
  );
  if (!own.rowCount) return res.status(404).json({ error: 'Registro no encontrado.' });
  const clean = cleanSets(req.body.sets, own.rows[0].kind);
  if (!clean.length) return res.status(400).json({ error: 'Añade al menos una serie con repeticiones.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM log_sets WHERE log_id = $1', [id]);
    let n = 1;
    for (const s of clean) {
      await client.query('INSERT INTO log_sets (log_id, set_number, reps, weight_kg, warmup, rir) VALUES ($1, $2, $3, $4, $5, $6)', [id, n++, s.reps, s.weight, s.warmup, s.rir]);
    }
    await client.query('COMMIT');
    res.json({ ok: true, sets: clean.length });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// ---------- Estimación de 1RM (fórmula de Epley) ----------
// 1RM = peso × (1 + reps / 30). Con 1 repetición el 1RM es el propio peso.
// Solo se estima con series de hasta 12 repeticiones (más allá pierde fiabilidad)
// y con carga mayor que 0 (ejercicios con peso corporal, tiempo o cardio no tienen 1RM).
// En dominadas asistidas la carga es: peso corporal − ayuda de la máquina.
const MAX_REPS_1RM = 12;
const epley = (weight, reps) =>
  weight > 0 && reps >= 1 && reps <= MAX_REPS_1RM ? (reps === 1 ? weight : weight * (1 + reps / 30)) : null;
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;

// SQL equivalente a epley() sobre la carga real de la serie
const E1RM_SQL = `CASE WHEN ${LOAD_SQL} > 0 AND s.reps BETWEEN 1 AND ${MAX_REPS_1RM}
  THEN (CASE WHEN s.reps = 1 THEN ${LOAD_SQL} ELSE ${LOAD_SQL} * (1 + s.reps / 30.0) END) END`;

// ---------- Mis récords ----------
app.get('/api/records', auth, wrap(async (req, res) => {
  const [{ rows }, bws] = await Promise.all([
    pool.query(
      `SELECT e.id AS exercise_id, e.name, e.muscle_group, e.subgroup, e.kind,
              l.id AS log_id, l.performed_at, s.reps, s.weight_kg::float AS weight
       FROM workout_logs l
       JOIN exercises e ON e.id = l.exercise_id
       JOIN log_sets s ON s.log_id = l.id
       WHERE l.user_id = $1 AND NOT s.warmup
       ORDER BY l.performed_at ASC, l.id ASC, s.set_number ASC`,
      [req.user.id]
    ),
    getBodyWeights(req.user.id),
  ]);

  const byEx = new Map();
  for (const row of rows) {
    let ex = byEx.get(row.exercise_id);
    if (!ex) {
      ex = {
        exercise_id: row.exercise_id,
        name: row.name,
        muscle_group: row.muscle_group,
        subgroup: row.subgroup,
        kind: row.kind,
        sessions: new Map(),
        repsByWeight: new Map(),
        weightByReps: new Map(),
        maxWeight: 0, maxWeightDate: null,
        maxReps: 0, maxRepsDate: null,
        minAssist: null, minAssistDate: null, firstAssist: null,
      };
      byEx.set(row.exercise_id, ex);
    }
    const kind = row.kind;
    const raw = Number(row.weight);
    const reps = Number(row.reps);
    const date = row.performed_at;

    // Carga real: kg en fuerza; peso corporal − ayuda en asistidas; nada en tiempo/cardio
    let weight = 0;
    if (kind === 'reps') weight = raw;
    else if (kind === 'assisted') {
      const bw = nearestBw(bws, date);
      weight = bw === null ? 0 : Math.max(0, bw - raw);
    }

    let ses = ex.sessions.get(row.log_id);
    if (!ses) {
      ses = { date, volume: 0, maxWeight: 0, e1rm: null, topSet: null, sets: 0, reps: 0, maxSet: 0, dist: 0, assist: null, loads: [] };
      ex.sessions.set(row.log_id, ses);
    }
    ses.sets += 1;
    ses.reps += reps;
    ses.maxSet = Math.max(ses.maxSet, reps);
    ses.volume += weight * reps;
    if (kind === 'cardio') ses.dist += raw;
    if (kind === 'assisted') {
      ses.assist = ses.assist === null ? raw : Math.min(ses.assist, raw);
      if (ex.minAssist === null || raw < ex.minAssist) { ex.minAssist = raw; ex.minAssistDate = date; }
      if (ex.firstAssist === null) ex.firstAssist = raw;
    }
    if (weight > ses.maxWeight) ses.maxWeight = weight;
    if (weight > 0 && (kind === 'reps' || kind === 'assisted')) ses.loads.push([round2(weight), reps]);
    const est = epley(weight, reps);
    if (est !== null && (ses.e1rm === null || est > ses.e1rm)) {
      ses.e1rm = est;
      ses.topSet = { weight, reps };
    }

    if (weight > ex.maxWeight) { ex.maxWeight = weight; ex.maxWeightDate = date; }
    if (reps > ex.maxReps) { ex.maxReps = reps; ex.maxRepsDate = date; }
    if (kind === 'reps' || kind === 'assisted') {
      // Máximas repeticiones para cada peso (en asistidas: para cada nivel de ayuda)
      const keyW = kind === 'assisted' ? raw : weight;
      const wk = keyW.toFixed(2);
      const prev = ex.repsByWeight.get(wk);
      if (!prev || reps > prev.reps) ex.repsByWeight.set(wk, { weight: keyW, reps, date });
      // Peso máximo (carga real) para cada número de repeticiones
      const prevW = ex.weightByReps.get(reps);
      if (!prevW || weight > prevW.weight) ex.weightByReps.set(reps, { reps, weight, date });
    }
  }

  const result = [...byEx.values()].map((ex) => {
    const strength = ex.kind === 'reps' || ex.kind === 'assisted';
    const sessions = [...ex.sessions.values()].map((s) => {
      const e1rm = s.e1rm === null ? null : round1(s.e1rm);
      return {
        date: s.date,
        volume: round2(s.volume),
        maxWeight: s.maxWeight,
        e1rm,
        topSet: s.topSet,
        sets: s.sets,
        totalReps: s.reps,
        maxSet: s.maxSet,
        dist: round2(s.dist),
        assist: s.assist,
        loads: s.loads,
        // Valor con el que se compara cada sesión para detectar récords
        metric: ex.kind === 'time' ? s.maxSet : ex.kind === 'cardio' ? s.reps : e1rm,
      };
    });

    // Mejor marca y fechas en las que se batió el récord
    let best = null, bestDate = null, bestSet = null, firstMetric = null;
    const prDates = [];
    for (const s of sessions) {
      if (s.metric === null) continue;
      if (firstMetric === null) firstMetric = s.metric;
      if (best === null) { best = s.metric; bestDate = s.date; bestSet = s.topSet; continue; }
      if (s.metric > best) { best = s.metric; bestDate = s.date; bestSet = s.topSet; prDates.push(s.date); }
    }

    let maxVolume = 0, maxVolumeDate = null, bestDur = 0, bestDurDate = null, bestDist = 0, bestDistDate = null;
    for (const s of sessions) {
      if (s.volume > maxVolume) { maxVolume = s.volume; maxVolumeDate = s.date; }
      if (s.totalReps > bestDur) { bestDur = s.totalReps; bestDurDate = s.date; }
      if (s.dist > bestDist) { bestDist = s.dist; bestDistDate = s.date; }
    }

    return {
      exercise_id: ex.exercise_id,
      name: ex.name,
      muscle_group: ex.muscle_group,
      subgroup: ex.subgroup,
      kind: ex.kind,
      e1rm: strength ? best : null, e1rmDate: strength ? bestDate : null, e1rmSet: strength ? bestSet : null,
      firstE1rm: strength ? firstMetric : null,
      bestMetric: best, firstMetric,
      maxWeight: ex.maxWeight, maxWeightDate: ex.maxWeightDate,
      maxReps: ex.maxReps, maxRepsDate: ex.maxRepsDate,
      maxVolume, maxVolumeDate,
      bestDur, bestDurDate, bestDist, bestDistDate,
      minAssist: ex.minAssist, minAssistDate: ex.minAssistDate, firstAssist: ex.firstAssist,
      hasBw: bws.length > 0,
      repsByWeight: [...ex.repsByWeight.values()].sort((a, b) => a.weight - b.weight),
      weightByReps: [...ex.weightByReps.values()].sort((a, b) => a.reps - b.reps),
      prDates,
      sessions,
      lastDate: sessions.length ? sessions[sessions.length - 1].date : null,
    };
  });

  res.json(result);
}));

// Historial paginado, con búsqueda y filtros. Marca los registros que fueron récord.
// Récord = mejor 1RM (fuerza y asistidas con peso corporal), serie más larga (tiempo) o mayor duración (cardio).
app.get('/api/history', auth, wrap(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 40, 1), 100);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const q = String(req.query.q || '').trim().slice(0, 60);
  const group = String(req.query.group || '').trim();
  const sub = String(req.query.sub || '').trim();
  const onlyPr = req.query.pr === '1';
  const pattern = q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null;

  const { rows } = await pool.query(
    `WITH per_log AS (
       SELECT l.id, l.exercise_id, l.performed_at, l.routine_id, e.kind,
              COALESCE(SUM(s.reps * ${LOAD_SQL}) FILTER (WHERE NOT s.warmup), 0)::float AS volume,
              MAX(${E1RM_SQL}) FILTER (WHERE NOT s.warmup)::float AS e1rm,
              (SUM(s.reps) FILTER (WHERE NOT s.warmup))::float AS total,
              (MAX(s.reps) FILTER (WHERE NOT s.warmup))::float AS max_set,
              json_agg(json_build_object('reps', s.reps, 'weight', s.weight_kg::float, 'warmup', s.warmup, 'rir', s.rir) ORDER BY s.set_number) AS sets
       FROM workout_logs l
       JOIN exercises e ON e.id = l.exercise_id
       JOIN log_sets s ON s.log_id = l.id
       ${BW_LATERAL}
       WHERE l.user_id = $1
       GROUP BY l.id, e.kind
     ), metr AS (
       SELECT p.*, CASE p.kind WHEN 'time' THEN p.max_set WHEN 'cardio' THEN p.total ELSE p.e1rm END AS metric
       FROM per_log p
     ), ranked AS (
       SELECT m.*,
              MAX(m.metric) OVER (PARTITION BY m.exercise_id ORDER BY m.performed_at, m.id
                                  ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_metric
       FROM metr m
     )
     SELECT r.id, r.performed_at, r.routine_id, r.exercise_id, e.name, e.muscle_group, e.subgroup, r.kind,
            r.sets, r.volume, r.e1rm,
            (r.metric IS NOT NULL AND r.prev_metric IS NOT NULL AND r.metric > r.prev_metric + 0.0001) AS is_pr
     FROM ranked r JOIN exercises e ON e.id = r.exercise_id
     WHERE ($2::text IS NULL OR e.name ILIKE $2)
       AND ($3::text = '' OR e.muscle_group = $3)
       AND ($7::text = '' OR e.subgroup = $7)
       AND (NOT $4::boolean OR (r.metric IS NOT NULL AND r.prev_metric IS NOT NULL AND r.metric > r.prev_metric + 0.0001))
     ORDER BY r.performed_at DESC, r.id DESC
     LIMIT $5 OFFSET $6`,
    [req.user.id, pattern, group, onlyPr, limit + 1, offset, sub]
  );

  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map((r) => ({
    ...r,
    e1rm: r.e1rm === null ? null : round1(r.e1rm),
    volume: Math.round(r.volume * 100) / 100,
  }));
  res.json({ items, hasMore });
}));

// Datos para las gráficas del historial: un registro por ejercicio y sesión (último año)
app.get('/api/stats', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.performed_at AS t, e.muscle_group AS g, e.subgroup AS sg, e.kind AS k,
            (COUNT(s.id) FILTER (WHERE NOT s.warmup))::int AS sets,
            COALESCE(SUM(s.reps * ${LOAD_SQL}) FILTER (WHERE NOT s.warmup), 0)::float AS volume,
            COALESCE(SUM(s.rir) FILTER (WHERE NOT s.warmup), 0)::int AS rir_sum,
            (COUNT(s.rir) FILTER (WHERE NOT s.warmup))::int AS rir_n
     FROM workout_logs l
     JOIN exercises e ON e.id = l.exercise_id
     JOIN log_sets s ON s.log_id = l.id
     ${BW_LATERAL}
     WHERE l.user_id = $1 AND l.performed_at > now() - interval '400 days'
     GROUP BY l.id, e.muscle_group, e.subgroup, e.kind
     HAVING COUNT(s.id) FILTER (WHERE NOT s.warmup) > 0
     ORDER BY l.performed_at ASC`,
    [req.user.id]
  );
  res.json({ logs: rows.map((r) => ({ t: r.t, g: r.g, sg: r.sg, k: r.k, s: r.sets, v: Math.round(r.volume), rs: r.rir_sum, rn: r.rir_n })) });
}));

app.delete('/api/logs/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM workout_logs WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

// ---------- Peso corporal ----------
// Se apunta cuando tú quieras (sin recordatorios). Un solo valor por día: si apuntas otro el mismo día, se actualiza.
app.get('/api/bodyweight', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id, day::text AS date, kg::float AS kg FROM body_weight WHERE user_id = $1 ORDER BY day ASC LIMIT 5000',
    [req.user.id]
  );
  res.json(rows);
}));

app.post('/api/bodyweight', auth, wrap(async (req, res) => {
  const kg = parseFloat(String(req.body.kg).replace(',', '.'));
  const date = String(req.body.date || '');
  if (!(kg >= 20 && kg <= 400)) return res.status(400).json({ error: 'Escribe un peso entre 20 y 400 kg.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z'))) {
    return res.status(400).json({ error: 'Fecha no válida.' });
  }
  if (Date.parse(date + 'T00:00:00Z') > Date.now() + 2 * 86400000) {
    return res.status(400).json({ error: 'No puedes apuntar un peso en el futuro.' });
  }
  const { rows } = await pool.query(
    `INSERT INTO body_weight (user_id, day, kg) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, day) DO UPDATE SET kg = EXCLUDED.kg
     RETURNING id, day::text AS date, kg::float AS kg`,
    [req.user.id, date, Math.round(kg * 100) / 100]
  );
  res.json(rows[0]);
}));

app.delete('/api/bodyweight/:id', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM body_weight WHERE id = $1 AND user_id = $2', [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

// ---------- Notas y objetivos ----------
app.get('/api/prefs', auth, wrap(async (req, res) => {
  const [ex, mu] = await Promise.all([
    pool.query('SELECT exercise_id, note, goal_kg::float AS goal FROM exercise_prefs WHERE user_id = $1', [req.user.id]),
    pool.query('SELECT muscle_group, sets FROM muscle_targets WHERE user_id = $1', [req.user.id]),
  ]);
  res.json({
    exercises: Object.fromEntries(ex.rows.map((r) => [r.exercise_id, { note: r.note, goal: r.goal }])),
    muscles: Object.fromEntries(mu.rows.map((r) => [r.muscle_group, r.sets])),
  });
}));

app.put('/api/exercises/:id/prefs', auth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const ex = await pool.query('SELECT id FROM exercises WHERE id = $1 AND (user_id IS NULL OR user_id = $2)', [id, req.user.id]);
  if (!ex.rowCount) return res.status(404).json({ error: 'Ejercicio no encontrado.' });
  const note = String(req.body.note || '').trim().slice(0, 500);
  const raw = String(req.body.goal ?? '').replace(',', '.').trim();
  const goal = raw === '' ? null : Number(raw);
  if (goal !== null && !(goal > 0 && goal <= 2000)) return res.status(400).json({ error: 'El objetivo debe estar entre 0 y 2000 kg.' });
  await pool.query(
    `INSERT INTO exercise_prefs (user_id, exercise_id, note, goal_kg) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, exercise_id) DO UPDATE SET note = EXCLUDED.note, goal_kg = EXCLUDED.goal_kg`,
    [req.user.id, id, note, goal]
  );
  res.json({ note, goal });
}));

// Se envían todos los grupos; vacío o 0 quita el objetivo
app.put('/api/muscle-targets', auth, wrap(async (req, res) => {
  const targets = req.body.targets || {};
  const clean = {};
  for (const g of GROUPS) {
    const n = parseInt(targets[g], 10);
    if (g !== 'Cardio' && n > 0 && n <= 60) clean[g] = n;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM muscle_targets WHERE user_id = $1', [req.user.id]);
    for (const [g, n] of Object.entries(clean)) {
      await client.query('INSERT INTO muscle_targets (user_id, muscle_group, sets) VALUES ($1, $2, $3)', [req.user.id, g, n]);
    }
    await client.query('COMMIT');
    res.json(clean);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

// ---------- Rutinas ----------
const ROUTINE_SELECT = `
  SELECT r.id, r.name, r.description,
    COALESCE((
      SELECT json_agg(json_build_object(
        'exercise_id', e.id, 'name', e.name, 'muscle_group', e.muscle_group, 'kind', e.kind,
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

// Hipoteca (módulo independiente)
require('./hipoteca')(app, { pool, auth, wrap });

// Comprobación de salud para Render
app.get('/health', (req, res) => res.send('ok'));

// ---------- Arranque ----------
initDb()
  .then(() => app.listen(PORT, () => console.log(`Servidor listo en el puerto ${PORT}`)))
  .catch((err) => {
    console.error('No se pudo preparar la base de datos:', err.message);
    process.exit(1);
  });
