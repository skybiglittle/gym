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

CREATE TABLE IF NOT EXISTS body_weight (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  kg NUMERIC(5,2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);

-- Nota y objetivo de peso de cada usuario en cada ejercicio
CREATE TABLE IF NOT EXISTS exercise_prefs (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  goal_kg NUMERIC(6,2),
  PRIMARY KEY (user_id, exercise_id)
);

-- Objetivo de series semanales por grupo muscular
CREATE TABLE IF NOT EXISTS muscle_targets (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muscle_group TEXT NOT NULL,
  sets INTEGER NOT NULL,
  PRIMARY KEY (user_id, muscle_group)
);
`;

const EXERCISES = {
  Pecho: ['Press de banca con agarre inverso', 
    'Press de banca', 'Press de banca inclinado', 'Press de banca declinado',
    'Press con mancuernas', 'Press inclinado con mancuernas', 'Aperturas con mancuernas',
    'Cruce de poleas', 'Fondos en paralelas', 'Peck deck',
  ],
  Espalda: ['Remo Pendlay', 'Remo en barra T', 'Encogimientos con barra', 
    'Dominadas', 'Jalón al pecho', 'Remo con barra', 'Remo con mancuerna',
    'Remo en polea baja', 'Peso muerto', 'Remo en máquina', 'Pull-over en polea',
  ],
  Hombro: ['Pájaros en banco inclinado', 'Press Arnold', 
    'Press militar', 'Press de hombros con mancuernas', 'Elevaciones laterales',
    'Elevaciones frontales', 'Pájaros', 'Face pull', 'Remo al mentón',
  ],
  'Bíceps': ['Curl araña', 'Curl inclinado con mancuernas', 'Curl con barra', 'Curl con mancuernas', 'Curl martillo', 'Curl predicador', 'Curl en polea'],
  'Tríceps': ['Extensión de tríceps tumbado con mancuernas', 'Rompecráneos con barra Z', 'Press francés', 'Extensión de tríceps en polea', 'Fondos en banco', 'Patada de tríceps', 'Press cerrado'],
  Piernas: ['Sentadilla sissy', 'Buenos días con barra', 'Peso muerto sumo', 'Sentadilla frontal', 
    'Sentadilla', 'Prensa de piernas', 'Peso muerto rumano', 'Zancadas',
    'Extensión de cuádriceps', 'Curl femoral', 'Elevación de talones', 'Hip thrust',
    'Sentadilla búlgara', 'Sentadilla goblet',
  ],
  Core: ['Caminata del oso', 'Plancha', 'Crunch abdominal', 'Elevación de piernas', 'Rueda abdominal', 'Russian twist'],
  Cardio: ['Cinta de correr', 'Bicicleta estática', 'Elíptica', 'Remo ergómetro'],
};

// Subgrupos musculares (solo en los grupos grandes; el resto de grupos no se subdivide)
const SUBGROUPS = {
  Espalda: ['Dorsal', 'Espalda alta'],
  Hombro: ['Deltoides anterior', 'Deltoides lateral', 'Deltoides posterior'],
  Piernas: ['Cuádriceps', 'Femoral', 'Glúteo', 'Gemelo'],
};
// Músculo principal de cada ejercicio global (cada ejercicio suma a un solo subgrupo)
const SUBGROUP_OF = {
  'Pájaros en banco inclinado': 'Deltoides posterior',
  'Sentadilla sissy': 'Cuádriceps',
  'Buenos días con barra': 'Femoral',
  'Peso muerto sumo': 'Glúteo',
  'Sentadilla frontal': 'Cuádriceps',
  'Remo Pendlay': 'Espalda alta',
  'Remo en barra T': 'Espalda alta',
  'Encogimientos con barra': 'Espalda alta',
  'Press Arnold': 'Deltoides anterior',
  Dominadas: 'Dorsal', 'Jalón al pecho': 'Dorsal', 'Remo con mancuerna': 'Dorsal', 'Pull-over en polea': 'Dorsal',
  'Remo con barra': 'Espalda alta', 'Remo en polea baja': 'Espalda alta', 'Peso muerto': 'Espalda alta', 'Remo en máquina': 'Espalda alta',
  'Press militar': 'Deltoides anterior', 'Press de hombros con mancuernas': 'Deltoides anterior', 'Elevaciones frontales': 'Deltoides anterior',
  'Elevaciones laterales': 'Deltoides lateral', 'Remo al mentón': 'Deltoides lateral',
  'Pájaros': 'Deltoides posterior', 'Face pull': 'Deltoides posterior',
  Sentadilla: 'Cuádriceps', 'Prensa de piernas': 'Cuádriceps', Zancadas: 'Cuádriceps', 'Extensión de cuádriceps': 'Cuádriceps',
  'Sentadilla búlgara': 'Cuádriceps', 'Sentadilla goblet': 'Cuádriceps',
  'Peso muerto rumano': 'Femoral', 'Curl femoral': 'Femoral',
  'Hip thrust': 'Glúteo', 'Elevación de talones': 'Gemelo',
};

// Tipo de ejercicio: reps (reps y kg), time (segundos), cardio (minutos y km), assisted (kg de ayuda)
const KINDS = { Plancha: 'time' };
const kindOf = (group, name) => KINDS[name] || (group === 'Cardio' ? 'cardio' : 'reps');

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
  {
    name: 'Full body B',
    description: 'Segunda versión del full body, para alternar con la primera.',
    items: [
      ['Peso muerto rumano', 3, '8-10'], ['Press inclinado con mancuernas', 3, '8-10'], ['Jalón al pecho', 3, '10-12'], ['Zancadas', 3, '10-12'], ['Press de hombros con mancuernas', 3, '8-10'], ['Crunch abdominal', 3, '15'],
    ],
  },
  {
    name: 'Pierna y glúteo',
    description: 'Énfasis en glúteo y femoral.',
    items: [
      ['Hip thrust', 4, '8-10'], ['Sentadilla búlgara', 3, '8-10'], ['Peso muerto rumano', 3, '8-10'], ['Prensa de piernas', 3, '10-12'], ['Curl femoral', 3, '10-12'], ['Elevación de talones', 3, '12-15'],
    ],
  },
  {
    name: 'Solo máquinas (principiante)',
    description: 'Recorrido guiado para empezar en el gimnasio.',
    items: [
      ['Prensa de piernas', 3, '10-12'], ['Peck deck', 3, '10-12'], ['Jalón al pecho', 3, '10-12'], ['Remo en máquina', 3, '10-12'], ['Curl femoral', 3, '10-12'], ['Extensión de tríceps en polea', 2, '12-15'], ['Curl en polea', 2, '12-15'],
    ],
  },
  {
    name: 'Solo mancuernas',
    description: 'Todo el cuerpo con un par de mancuernas y un banco.',
    items: [
      ['Sentadilla goblet', 3, '10-12'], ['Press con mancuernas', 3, '8-12'], ['Remo con mancuerna', 3, '8-12'], ['Press de hombros con mancuernas', 3, '8-12'], ['Curl martillo', 2, '10-12'], ['Patada de tríceps', 2, '12-15'],
    ],
  },
  {
    name: 'Exprés (30 minutos)',
    description: 'Lo básico cuando tienes poco tiempo.',
    items: [
      ['Sentadilla', 3, '8-10'], ['Press de banca', 3, '8-10'], ['Remo con barra', 3, '8-10'], ['Plancha', 2, '45 s'],
    ],
  },
  {
    name: 'Hombros y brazos',
    description: 'Día extra para hombro, bíceps y tríceps.',
    items: [
      ['Press militar', 3, '8-10'], ['Elevaciones laterales', 4, '12-15'], ['Pájaros', 3, '12-15'], ['Curl con barra', 3, '8-10'], ['Press francés', 3, '8-10'], ['Curl martillo', 2, '10-12'], ['Extensión de tríceps en polea', 2, '12-15'],
    ],
  },
  {
    name: 'Pecho y espalda',
    description: 'Empujes y tirones alternados.',
    items: [
      ['Press de banca inclinado', 4, '8-10'], ['Dominadas', 4, '6-10'], ['Press con mancuernas', 3, '8-12'], ['Remo en polea baja', 3, '10-12'], ['Cruce de poleas', 3, '12-15'], ['Pull-over en polea', 3, '12-15'],
    ],
  },
  {
    name: 'Core',
    description: 'Sesión corta de abdomen, para añadir a otro día.',
    items: [
      ['Plancha', 3, '45 s'], ['Elevación de piernas', 3, '10-15'], ['Russian twist', 3, '20'], ['Rueda abdominal', 3, '8-12'], ['Crunch abdominal', 3, '15'],
    ],
  },
  {
    name: 'Fuerza básica',
    description: 'Pocos ejercicios, más peso y descansos largos. Con técnica ya aprendida.',
    items: [
      ['Sentadilla', 5, '5'], ['Press de banca', 5, '5'], ['Peso muerto', 3, '5'], ['Press militar', 3, '6'], ['Remo con barra', 4, '6'],
    ],
  },
];

async function initDb() {
  await pool.query(SCHEMA);

  // RIR: repeticiones que te quedaban al terminar la serie (opcional, NULL = sin anotar)
  await pool.query('ALTER TABLE log_sets ADD COLUMN IF NOT EXISTS rir SMALLINT');

  // Series de calentamiento (no cuentan en récords, volumen ni series por músculo)
  await pool.query('ALTER TABLE log_sets ADD COLUMN IF NOT EXISTS warmup BOOLEAN NOT NULL DEFAULT false');

  // Migración: subgrupo muscular. Una sola vez, intenta clasificar tus ejercicios propios por su nombre.
  const hasSub = await pool.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'exercises' AND column_name = 'subgroup'"
  );
  if (!hasSub.rowCount) {
    await pool.query('ALTER TABLE exercises ADD COLUMN subgroup TEXT');
    const guess = [
      ['Piernas', 'Gemelo', 'gemelo|talones|sóleo|soleo'],
      ['Piernas', 'Glúteo', 'hip thrust|glúteo|gluteo|patada|abducci'],
      ['Piernas', 'Femoral', 'femoral|isquio|contracci.n pierna|curl de pierna|rumano'],
      ['Piernas', 'Cuádriceps', 'cu.driceps|prensa|sentadilla|extensi.n|zancada|desplante|hack'],
      ['Espalda', 'Dorsal', 'dominada|jal.n|pulldown|pull-over|pullover'],
      ['Espalda', 'Espalda alta', 'remo|trapecio|encogimiento|peso muerto'],
      ['Hombro', 'Deltoides posterior', 'p.jaro|posterior|face pull|reverse'],
      ['Hombro', 'Deltoides lateral', 'lateral|remo al ment.n'],
      ['Hombro', 'Deltoides anterior', 'press|militar|arnold|frontal'],
    ];
    for (const [group, sub, re] of guess) {
      await pool.query(
        'UPDATE exercises SET subgroup = $1 WHERE user_id IS NOT NULL AND subgroup IS NULL AND muscle_group = $2 AND name ~* $3',
        [sub, group, re]
      );
    }
  }

  // Migración: columna "kind" en exercises (solo la primera vez)
  const hasKind = await pool.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name = 'exercises' AND column_name = 'kind'"
  );
  if (!hasKind.rowCount) {
    await pool.query("ALTER TABLE exercises ADD COLUMN kind TEXT NOT NULL DEFAULT 'reps'");
    // Los ejercicios que ya tuvieras de dominadas asistidas pasan a ese tipo
    await pool.query("UPDATE exercises SET kind = 'assisted' WHERE lower(name) LIKE 'dominadas asistidas%'");
  }

  // Toda la biblioteca también se puede registrar
  const src = require('fs').readFileSync(require('path').join(__dirname, 'public', 'biblioteca.js'), 'utf8');
  const library = JSON.parse(src.match(/const D = (\[.*\]);/)[1]);
  const GRUPO = { Pe: 'Pecho', Es: 'Espalda', Ho: 'Hombro', Bi: 'Bíceps', Tr: 'Tríceps', Pi: 'Piernas', Gl: 'Piernas', Co: 'Core', Ca: 'Cardio' };
  const seen = new Set(Object.values(EXERCISES).flat().map((n) => n.toLowerCase()));
  for (const e of library) {
    if (seen.has(e.n.toLowerCase())) continue;
    seen.add(e.n.toLowerCase());
    const group = GRUPO[e.g] || (/curl/i.test(e.n) ? 'Bíceps' : 'Tríceps');
    const n = e.n.toLowerCase();
    let sg = null;
    if (group === 'Espalda') sg = /jalón|dominada|pull-over/.test(n) ? 'Dorsal' : 'Espalda alta';
    if (group === 'Hombro') sg = /lateral/.test(n) ? 'Deltoides lateral' : /pájaro|face pull|y-t-w/.test(n) ? 'Deltoides posterior' : 'Deltoides anterior';
    if (group === 'Piernas') sg = e.g === 'Gl' || /glúteo|hip thrust|abduc|clamshell/.test(n) ? 'Glúteo' : /femoral|nordic|muerto|buenos días/.test(n) ? 'Femoral' : /gemelo|talones/.test(n) ? 'Gemelo' : 'Cuádriceps';
    const time = /isométric|hollow|pino en pared|^plancha( lateral| alta| sobre banco|$)/.test(n);
    await pool.query(
      `INSERT INTO exercises (name, muscle_group, user_id, kind, subgroup) VALUES ($1, $2, NULL, $3, $4)
       ON CONFLICT (name) WHERE user_id IS NULL DO NOTHING`,
      [e.n, group, group === 'Cardio' ? 'cardio' : time ? 'time' : 'reps', SUBGROUP_OF[e.n] || sg]
    );
  }

  // Ejercicios globales (se insertan solo los que falten)
  for (const [group, names] of Object.entries(EXERCISES)) {
    for (const name of names) {
      await pool.query(
        `INSERT INTO exercises (name, muscle_group, user_id, kind, subgroup) VALUES ($1, $2, NULL, $3, $4)
         ON CONFLICT (name) WHERE user_id IS NULL DO UPDATE SET kind = EXCLUDED.kind, subgroup = EXCLUDED.subgroup`,
        [name, group, kindOf(group, name), SUBGROUP_OF[name] || null]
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

module.exports = { pool, initDb, SUBGROUPS };
