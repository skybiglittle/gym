const $ = (s, r = document) => r.querySelector(s);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const GROUPS = ['Pecho', 'Espalda', 'Hombro', 'Bíceps', 'Tríceps', 'Piernas', 'Core', 'Cardio'];
// Subgrupos musculares (solo los grupos grandes se subdividen)
const SUBGROUPS = {
  Espalda: ['Dorsal', 'Espalda alta'],
  Hombro: ['Deltoides anterior', 'Deltoides lateral', 'Deltoides posterior'],
  Piernas: ['Cuádriceps', 'Femoral', 'Glúteo', 'Gemelo'],
};
// Colores inspirados en los discos de competición
const GROUP_COLORS = {
  Pecho: '#c8312b',
  Espalda: '#1f5fbf',
  Hombro: '#2e8b57',
  'Bíceps': '#e0701f',
  'Tríceps': '#7a4fb5',
  Piernas: '#e6b422',
  Core: '#5b6b75',
  Cardio: '#0e9aa7',
};
const plate = (g) => `<span class="plate" style="--c:${GROUP_COLORS[g] || '#888'}"></span>`;

// Guardar preferencias en el móvil (si el navegador lo permite)
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v === null ? d : v;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};

const state = {
  tab: 'today', // vista actual: today, routines, exercises, suggested, history, summary, records, body
  lastTrain: 'routines',
  lastProg: 'summary',
  exercises: [],
  routines: [],
  suggested: [],
  filter: 'Todos',
  search: '',
  authMode: 'login',
  builder: null, // { id?, name, items: [{exercise_id,name,muscle_group,sets,reps}], q }
  session: null, // entreno guiado en curso
  prefs: { exercises: {}, muscles: {} }, // notas y objetivos
};

// ---------- Utilidades ----------
async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    const err = new Error('No hay conexión con el servidor.');
    err.offline = true;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login' && path !== '/me') {
    showAuth();
    throw new Error(data.error || 'Inicia sesión.');
  }
  if (!res.ok) throw new Error(data.error || 'Algo salió mal.');
  if (path === '/logs' && opts.method === 'POST') {
    const ex = state.exercises.find((e) => e.id === Number(opts.body.exercise_id));
    if (ex) ex.last_used = new Date().toISOString();
  }
  return data;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });
const fmtShort = (iso) => new Date(iso).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
const fmtKg = (n) => (Number.isInteger(n) ? String(n) : String(n).replace('.', ','));
// Tipos de ejercicio: reps (reps y kg) · time (segundos) · cardio (minutos y km) · assisted (reps y kg de ayuda)
const KIND_LABEL = { reps: 'Reps y kg', time: 'Tiempo (plancha…)', cardio: 'Cardio (min y km)', assisted: 'Asistido (kg de ayuda)' };
const KIND_SHORT = { time: 'tiempo', cardio: 'cardio', assisted: 'asistido' };
const exKind = (id, fallback) => (state.exercises.find((e) => e.id === id) || {}).kind || fallback || 'reps';
const fmtDur = (sec) => (sec < 120 ? `${sec} s` : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')} min`);
const fmtSetsRaw = (sets, kind = 'reps') =>
  sets
    .map((s) =>
      kind === 'time' ? `${s.reps} s${s.weight ? ` +${fmtKg(s.weight)} kg` : ''}`
      : kind === 'cardio' ? `${s.reps} min${s.weight ? ` · ${fmtKg(s.weight)} km` : ''}`
      : kind === 'assisted' ? `${s.reps}×(−${fmtKg(s.weight)} kg ayuda)`
      : `${s.reps}×${fmtKg(s.weight)} kg`
    )
    .join(' · ');
const hasRir = (x) => x.rir !== null && x.rir !== undefined && x.rir !== '' && !x.warmup;
const fmtSets = (sets, kind = 'reps') =>
  sets.map((x) => (x.warmup ? '(c) ' : '') + fmtSetsRaw([x], kind) + (hasRir(x) ? ` (RIR ${x.rir})` : '')).join(' · ');

// Aviso de récords al guardar (sirve para todos los tipos de ejercicio)
function recordsToast(rec, fallback) {
  const out = [];
  if (rec?.weight) out.push('🏋️ Peso');
  if (rec?.reps) out.push('🔁 Repeticiones');
  if (rec?.volume) out.push('📈 Volumen');
  if (rec?.assist) out.push('🪢 Menos ayuda');
  if (rec?.time) out.push('⏱️ Tiempo');
  if (rec?.duration) out.push('⏱️ Duración');
  if (rec?.distance) out.push('📍 Distancia');
  toast(out.length ? `🏆 ¡NUEVO RÉCORD PERSONAL! ${out.join(' · ')}` : fallback);
}

// ---------- Mantener la pantalla encendida (entreno o descanso en marcha) ----------
let wake = null;
async function updateAwake() {
  const need = !!state.session || rest.end > 0 || rest.done;
  try {
    if (need && !wake && navigator.wakeLock) {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => (wake = null));
    } else if (!need && wake) {
      await wake.release();
      wake = null;
    }
  } catch {}
}

// ---------- Temporizador de descanso ----------
const REST_PRESETS = [
  [60, '60 s'],
  [90, '90 s'],
  [120, '2 min'],
  [180, '3 min'],
];
const rest = {
  end: 0, // momento (ms) en que termina; 0 = parado
  total: 90,
  last: Number(store.get('restLast', 90)) || 90,
  done: false,
  tick: null,
  doneTimer: null,
  audio: null,
};
const restFmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const restLeft = () => Math.max(0, Math.ceil((rest.end - Date.now()) / 1000));
const restMode = () => (rest.end ? 'run' : rest.done ? 'done' : 'idle');

function unlockAudio() {
  try {
    rest.audio = rest.audio || new (window.AudioContext || window.webkitAudioContext)();
    if (rest.audio.state === 'suspended') rest.audio.resume();
  } catch {}
}

function beep() {
  try {
    unlockAudio();
    const ctx = rest.audio;
    [0, 0.28, 0.56].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      o.connect(g);
      g.connect(ctx.destination);
      const at = ctx.currentTime + t;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.4, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      o.start(at);
      o.stop(at + 0.22);
    });
  } catch {}
}

function restStart(sec = rest.last) {
  rest.last = sec;
  store.set('restLast', sec);
  rest.total = sec;
  rest.end = Date.now() + sec * 1000;
  rest.done = false;
  clearTimeout(rest.doneTimer);
  unlockAudio(); // el navegador solo permite sonido tras un toque del usuario
  if (!rest.tick) rest.tick = setInterval(restTick, 250);
  renderRest();
  updateAwake();
}

function restStop() {
  rest.end = 0;
  rest.done = false;
  clearTimeout(rest.doneTimer);
  clearInterval(rest.tick);
  rest.tick = null;
  renderRest();
  updateAwake();
}

function restPaint(left) {
  document.querySelectorAll('[data-rest-time]').forEach((el) => (el.textContent = restFmt(left)));
  const pct = Math.min(100, Math.max(0, 100 - (left / rest.total) * 100));
  document.querySelectorAll('[data-rest-bar]').forEach((el) => (el.style.width = pct + '%'));
}

function restTick() {
  if (!rest.end) return;
  const left = restLeft();
  if (left > 0) return restPaint(left);
  // Se acabó el descanso
  rest.end = 0;
  rest.done = true;
  clearInterval(rest.tick);
  rest.tick = null;
  beep();
  try {
    navigator.vibrate && navigator.vibrate([250, 120, 250, 120, 250]);
  } catch {}
  rest.doneTimer = setTimeout(() => {
    rest.done = false;
    renderRest();
    updateAwake();
  }, 6000);
  renderRest();
}

function restMarkup(mode) {
  if (mode === 'run') {
    return `<div class="rest-row"><span class="rest-label">Descanso</span>
      <strong class="rest-time" data-rest-time>${restFmt(restLeft())}</strong>
      <button class="btn btn-small" data-rest-add type="button">+30 s</button>
      <button class="btn btn-small" data-rest-stop type="button">Parar</button></div>
      <div class="rest-track"><div class="rest-fill" data-rest-bar></div></div>`;
  }
  if (mode === 'done') {
    return `<div class="rest-row"><strong class="rest-time">¡Descanso terminado!</strong>
      <button class="btn btn-small" data-rest-stop type="button">Vale</button></div>`;
  }
  return `<div class="rest-row"><span class="rest-label">Descanso</span>
    <div class="rest-presets">${REST_PRESETS.map(
      ([s, l]) => `<button class="chip-s" data-rest-pick="${s}" aria-pressed="${rest.last === s}" type="button">${l}</button>`
    ).join('')}</div>
    <button class="btn btn-small" data-rest-go type="button">Iniciar</button></div>`;
}

// Pinta el temporizador en todos los sitios donde haya uno (ventana, entreno, barra inferior)
function renderRest() {
  const mode = restMode();
  const dlgOpen = $('#logger').open;
  document.querySelectorAll('[data-rest]').forEach((el) => {
    if (el.id === 'rest-global') {
      // La barra inferior solo aparece cuando el descanso corre y no hay otro temporizador a la vista
      el.hidden = mode === 'idle' || (!!state.session && state.tab === 'routines') || dlgOpen;
      if (el.hidden) return;
    }
    const key = mode + (mode === 'idle' ? ':' + rest.last : '');
    if (el.dataset.mode !== key) {
      el.dataset.mode = key;
      el.innerHTML = restMarkup(mode);
    }
  });
  if (mode === 'run') restPaint(restLeft());
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-rest-pick],[data-rest-go],[data-rest-add],[data-rest-stop]');
  if (!t) return;
  if (t.dataset.restPick) {
    rest.last = Number(t.dataset.restPick);
    store.set('restLast', rest.last);
    renderRest();
  } else if ('restGo' in t.dataset) {
    restStart(rest.last);
  } else if ('restAdd' in t.dataset) {
    rest.end += 30000;
    rest.total += 30;
    restPaint(restLeft());
  } else if ('restStop' in t.dataset) {
    restStop();
  }
});

document.addEventListener('visibilitychange', () => {
  restTick();
  if (document.visibilityState === 'visible') updateAwake();
});
$('#logger').addEventListener('close', renderRest);

// ---------- Acceso ----------
function showAuth() {
  state.session = null;
  state.builder = null;
  $('#app').hidden = true;
  $('#auth').hidden = false;
  renderAuthMode();
}

function renderAuthMode() {
  const login = state.authMode === 'login';
  $('#auth-submit').textContent = login ? 'Entrar' : 'Crear cuenta';
  $('#auth-toggle').textContent = login ? 'No tengo cuenta, quiero crear una' : 'Ya tengo cuenta, quiero entrar';
  $('#a-pass').autocomplete = login ? 'current-password' : 'new-password';
  $('#auth-error').textContent = '';
}

$('#auth-toggle').addEventListener('click', () => {
  state.authMode = state.authMode === 'login' ? 'register' : 'login';
  renderAuthMode();
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#auth-submit');
  btn.disabled = true;
  $('#auth-error').textContent = '';
  try {
    const path = state.authMode === 'login' ? '/login' : '/register';
    const data = await api(path, {
      method: 'POST',
      body: { username: $('#a-user').value, password: $('#a-pass').value },
    });
    $('#a-pass').value = '';
    await startApp(data.username);
  } catch (err) {
    $('#auth-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/logout', { method: 'POST' }).catch(() => {});
  restStop();
  showAuth();
});

async function startApp(username) {
  $('#auth').hidden = true;
  $('#app').hidden = false;
  $('#who-name').textContent = username;
  state.tab = 'exercises';
  $('#view').innerHTML = '<p class="muted">Cargando…</p>';
  try {
    [state.exercises, state.routines, state.suggested, state.prefs] = await Promise.all([
      api('/exercises'),
      api('/routines'),
      api('/routines/suggested'),
      api('/prefs'),
    ]);
    render();
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

// ---------- Navegación ----------
// Barra de abajo: Hoy · Entrenar · Historial · Progreso. Entrenar y Progreso tienen secciones arriba.
const NAV_OF = { today: 'today', routines: 'train', exercises: 'train', suggested: 'train', history: 'history', summary: 'progress', records: 'progress', body: 'progress', library: 'library' };
const SECTIONS = {
  train: [['routines', 'Rutinas'], ['exercises', 'Ejercicios'], ['suggested', 'Sugeridas']],
  progress: [['summary', 'Resumen'], ['records', 'Récords'], ['body', 'Cuerpo']],
};

function goto(view) {
  state.tab = view;
  render();
  window.scrollTo({ top: 0 });
}

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  const n = b.dataset.tab;
  goto(n === 'train' ? (state.session ? 'routines' : 'exercises') : n === 'progress' ? 'records' : n);
});
$('#seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sec]');
  if (b) goto(b.dataset.sec);
});

function render() {
  const nav = NAV_OF[state.tab];
  document.querySelectorAll('#tabs [data-tab]').forEach((t) => {
    if (t.dataset.tab === nav) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  if (nav === 'train') state.lastTrain = state.tab;
  if (nav === 'progress') state.lastProg = state.tab;
  const secs = SECTIONS[nav];
  const seg = $('#seg');
  seg.hidden = !secs;
  seg.innerHTML = secs
    ? `<div class="seg" role="group" aria-label="Secciones">${secs
        .map(([id, l]) => `<button class="seg-b" data-sec="${id}" aria-pressed="${id === state.tab}" type="button">${l}</button>`)
        .join('')}</div>`
    : '';

  const views = {
    today: viewToday,
    exercises: viewExercises,
    routines: viewRoutines,
    suggested: viewSuggested,
    history: viewHistory,
    summary: viewProgress,
    records: viewRecords,
    body: viewBody,
    library: () => window.Biblioteca.mount($('#view')),
  };
  views[state.tab]();
  renderRest();
}

// ---------- Series: editor compartido (ventana de ejercicio y entreno guiado) ----------
const UNITS = { reps: ['Reps', 'Kg'], time: ['Seg', 'Kg extra'], cardio: ['Min', 'Km'], assisted: ['Reps', 'Kg ayuda'] };
const PRESETS = { reps: [6, 8, 10, 12, 15], assisted: [6, 8, 10, 12, 15], time: [20, 30, 45, 60, 90], cardio: [] };
const blankRow = (kind = 'reps') => ({ reps: { reps: '10', assisted: '8', time: '30', cardio: '20' }[kind] || '10', weight: '', rir: '', done: false });

function initialRows(history, targetSets = 0, kind = 'reps') {
  const last = history[0];
  const rows = last
    ? last.sets.map((s) => ({ reps: s.reps, weight: s.weight, rir: '', done: false, warmup: !!s.warmup }))
    : Array.from({ length: kind === 'cardio' ? 1 : Math.max(targetSets, 3) }, () => blankRow(kind));
  if (last && targetSets && rows.length < targetSets) {
    const base = rows[rows.length - 1];
    while (rows.length < targetSets) rows.push({ ...base });
  }
  return rows;
}

const cleanSets = (rows) =>
  rows
    .map((r) => ({ reps: parseInt(r.reps, 10), weight: parseFloat(String(r.weight).replace(',', '.')) || 0, warmup: !!r.warmup, rir: r.rir === '' || r.rir == null || r.warmup ? null : parseInt(r.rir, 10) }))
    .filter((s) => Number.isInteger(s.reps) && s.reps > 0);

// Las series de calentamiento no cuentan para sugerir progresión
const workOnly = (history) => history.map((h) => ({ ...h, sets: h.sets.filter((x) => !x.warmup) })).filter((h) => h.sets.length);

// ---------- Sugerencia de progresión ----------
// Doble progresión (ACSM, Progression Models in Resistance Training, 2009): primero subes repeticiones dentro de un
// rango y, cuando llegas al tope en todas las series durante 2 sesiones seguidas, subes la carga un 2-10 %.
function parseRange(t) {
  const m = String(t || '').match(/(\d+)\s*-\s*(\d+)/);
  if (m) return [+m[1], +m[2]];
  const n = parseInt(t, 10);
  return n ? [n, n] : [8, 12];
}

// RIR (repeticiones en reserva) medio de unas series; null si no lo anotaste
const rirAvg = (sets) => {
  const v = sets.map((x) => x.rir).filter((r) => r !== null && r !== undefined && r !== '');
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const fmtRir = (r) => String(Math.round(r * 10) / 10).replace('.', ',');
const nextLoad = (w) => {
  const step = w < 20 ? 1 : 2.5;
  return w + Math.max(step, Math.round((w * 0.03) / step) * step);
};

const lastBlock = (history, range, kind = 'reps') => {
  return (
    (history.length
      ? `<div class="last">${history
          .slice(0, 3)
          .map((h) => `<div><b>${fmtShort(h.performed_at)}:</b> ${esc(fmtSets(h.sets, kind))}</div>`)
          .join('')}</div>`
      : '<div class="last">Primera vez con este ejercicio. ¡A por ello!</div>') +
    '<div data-recs></div>'
  );
};

// ---------- Notas y objetivo de cada ejercicio ----------
const prefsBlock = (id, kind) => {
  const p = state.prefs.exercises[id] || {};
  return `<div class="prefs" data-prefs="${id}">
    <label>Notas<textarea data-p="note" rows="2" maxlength="500" placeholder="Altura del banco, agarre, asiento…">${esc(p.note || '')}</textarea></label>
    ${kind === 'reps' ? `<label>Objetivo (kg)<input data-p="goal" inputmode="decimal" value="${p.goal ? esc(fmtKg(p.goal)) : ''}" placeholder="Sin objetivo"></label>` : ''}
  </div>`;
};
const prefTimers = {};
let prefQueue = Promise.resolve(); // los guardados van en orden, uno detrás de otro
function bindPrefs(root) {
  const box = $('[data-prefs]', root);
  if (!box) return;
  const id = Number(box.dataset.prefs);
  const save = () => {
    clearTimeout(prefTimers[id]);
    const body = { ...state.prefs.exercises[id] };
    prefQueue = prefQueue
      .then(() => api(`/exercises/${id}/prefs`, { method: 'PUT', body }))
      .catch((err) => toast(err.message, true));
  };
  box.addEventListener('input', (e) => {
    const p = (state.prefs.exercises[id] ||= { note: '', goal: null });
    p[e.target.dataset.p] = e.target.value;
    clearTimeout(prefTimers[id]);
    prefTimers[id] = setTimeout(save, 900);
  });
  box.addEventListener('change', save);
}

// ---------- Calculadora de discos ----------
const PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];
const PLATE_COL = { 25: '#c8312b', 20: '#1f5fbf', 15: '#e6b422', 10: '#2e8b57', 5: '#9aa7ae', 2.5: '#14212a', 1.25: '#566771' };

function platesPerSide(total, bar) {
  let side = (total - bar) / 2;
  if (!(side >= 0)) return null;
  const out = [];
  for (const p of PLATES) {
    const n = Math.floor(side / p + 1e-9);
    if (n) { out.push({ p, n }); side -= n * p; }
  }
  return { out, missing: Math.round(side * 2 * 100) / 100 };
}

function openPlates(startWeight) {
  let dlg = $('#plates');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'plates';
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = `
    <div class="dlg-head"><h3>🧮 Calculadora de discos</h3>
      <button class="x" id="pl-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      <label>Peso total (kg)
        <input id="pl-total" inputmode="decimal" value="${esc(startWeight || '')}" placeholder="60"></label>
      <div class="rep-presets"><span>Barra:</span>
        ${[20, 15, 10].map((b) => `<button class="chip-s" data-bar="${b}" type="button">${b} kg</button>`).join('')}</div>
      <div id="pl-out"></div>
    </div>`;

  let bar = Number(store.get('plateBar', 20)) || 20;
  const paint = () => {
    dlg.querySelectorAll('[data-bar]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.bar) === bar)));
    const total = parseFloat($('#pl-total', dlg).value.replace(',', '.'));
    const el = $('#pl-out', dlg);
    if (!(total > 0)) { el.innerHTML = '<p class="muted">Escribe el peso total.</p>'; return; }
    const r = platesPerSide(total, bar);
    if (!r) { el.innerHTML = `<p class="muted">Eso es menos que la barra (${bar} kg).</p>`; return; }
    el.innerHTML = `<p><b>Por cada lado:</b></p>
      ${r.out.length
        ? `<div class="plate-pills">${r.out.map((x) => `<span class="plate-pill" style="background:${PLATE_COL[x.p]}">${x.n} × ${fmtKg(x.p)}</span>`).join('')}</div>`
        : '<p class="muted">Solo la barra.</p>'}
      ${r.missing ? `<p class="muted">Con estos discos faltan ${fmtKg(r.missing)} kg para llegar exacto.</p>` : ''}`;
  };
  $('#pl-total', dlg).addEventListener('input', paint);
  dlg.querySelectorAll('[data-bar]').forEach((b) =>
    b.addEventListener('click', () => {
      bar = Number(b.dataset.bar);
      store.set('plateBar', bar);
      paint();
    })
  );
  $('#pl-close', dlg).onclick = () => dlg.close();
  paint();
  if (!dlg.open) dlg.showModal();
}

// Explicación del ejercicio (plegada), si está en la biblioteca
function howBlock(name) {
  const x = window.Biblioteca.how(name);
  return x ? `<details class="how"><summary>Cómo se hace</summary>${x.p ? `<p><b>Colócate:</b> ${esc(x.p)}</p>` : ''}<p><b>Ejecución:</b> ${esc(x.h)}</p></details>` : '';
}

// Dibuja las filas de series dentro de "root". Las modificaciones se guardan en "rows".
function mountSetEditor(root, rows, kind = 'reps') {
  const presets = PRESETS[kind] || [];
  const warmable = kind === 'reps' || kind === 'assisted';
  let showRir = store.get('showRir', '0') === '1'; // oculto por defecto
  const draw = () => {
    const rirOn = warmable && showRir;
    root.innerHTML = `
    ${presets.length ? `<div class="rep-presets">
      <span>${kind === 'time' ? 'Segundos' : 'Repeticiones'} para todas:</span>
      ${presets.map((n) => `<button class="chip-s" data-reps="${n}" type="button"
          aria-pressed="${rows.every((r) => Number(r.reps) === n)}">${n}</button>`).join('')}
    </div>` : ''}
    <div class="set-grid${rirOn ? ' rir' : ''}">
      <span class="h">${kind === 'cardio' ? 'Tramo' : 'Serie'}</span><span class="h">${UNITS[kind][0]}</span><span class="h">${UNITS[kind][1]}</span>${rirOn ? '<span class="h" title="Repeticiones en reserva">RIR</span>' : ''}<span class="h">Hecha</span><span></span>
      ${rows
        .map(
          (r, i) => `${warmable
          ? `<button class="set-n wu${r.warmup ? ' on' : ''}" data-warm="${i}" type="button" aria-pressed="${!!r.warmup}"
              aria-label="Serie ${i + 1}: marcar como calentamiento">${r.warmup ? 'C' : i + 1}</button>`
          : `<span class="set-n">${i + 1}</span>`}
        <input inputmode="numeric" data-i="${i}" data-k="reps" value="${esc(r.reps)}" aria-label="${UNITS[kind][0]} ${i + 1}">
        <input inputmode="decimal" data-i="${i}" data-k="weight" value="${esc(r.weight)}" aria-label="${UNITS[kind][1]} ${i + 1}">
        ${rirOn ? `<input class="rir-in" inputmode="numeric" maxlength="2" data-i="${i}" data-k="rir" value="${esc(r.rir ?? '')}" placeholder="–"
          ${r.warmup ? 'disabled' : ''} aria-label="RIR serie ${i + 1}: repeticiones que te quedaban">` : ''}
        <button class="check${r.done ? ' on' : ''}" data-check="${i}" type="button" aria-pressed="${!!r.done}"
          aria-label="Hecha: empezar descanso">✓</button>
        <button class="x" data-del="${i}" type="button" aria-label="Quitar ${i + 1}">✕</button>`
        )
        .join('')}
    </div>
    ${warmable ? `<div class="bump"><span>${UNITS[kind][1]} (series sin hacer):</span>
      <button class="btn btn-small" data-bump="-2.5" type="button">−2,5</button>
      <button class="btn btn-small" data-bump="2.5" type="button">+2,5</button></div>` : ''}
    <div class="set-tools">
      <button class="btn btn-small" data-add-set type="button">${kind === 'cardio' ? 'Añadir tramo' : 'Añadir serie'}</button>
      ${kind === 'reps' ? '<button class="btn btn-small" data-plates type="button">🧮 Discos</button>' : ''}
      ${warmable ? `<button class="btn btn-small" data-rir type="button" aria-pressed="${showRir}">${showRir ? 'Ocultar RIR' : 'Mostrar RIR'}</button>` : ''}
    </div>
    ${warmable ? '<p class="muted hint">Toca el número de una serie para marcarla como calentamiento (C): no cuenta en récords ni en el volumen.' + (rirOn ? ' <b>RIR</b> (opcional): repeticiones que te quedaban al acabar; 0 = al fallo.' : '') + '</p>' : ''}`;
  };
  draw();

  let lastIdx = 0; // última serie en la que tocaste el peso (para la calculadora de discos)
  root.addEventListener('focusin', (e) => {
    if (e.target.dataset && e.target.dataset.k === 'weight') lastIdx = Number(e.target.dataset.i);
  });
  root.addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) rows[i][e.target.dataset.k] = e.target.value;
  });
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-rir]')) {
      showRir = !showRir;
      store.set('showRir', showRir ? '1' : '0');
      draw();
      return;
    }
    const preset = e.target.closest('[data-reps]');
    if (preset) {
      rows.forEach((r) => (r.reps = preset.dataset.reps));
      draw();
      return;
    }
    const wm = e.target.closest('[data-warm]');
    if (wm) {
      const r = rows[Number(wm.dataset.warm)];
      r.warmup = !r.warmup;
      if (r.warmup) r.rir = '';
      draw();
      return;
    }
    const bump = e.target.closest('[data-bump]');
    if (bump) {
      const pending = rows.filter((r) => !r.done && !r.warmup);
      const filled = pending.filter((r) => String(r.weight) !== '');
      // Las casillas vacías no se tocan, salvo que estén todas vacías
      for (const r of filled.length ? filled : pending) {
        const w = parseFloat(String(r.weight).replace(',', '.')) || 0;
        r.weight = fmtKg(Math.round(Math.max(0, w + Number(bump.dataset.bump)) * 100) / 100);
      }
      draw();
      return;
    }
    const del = e.target.closest('[data-del]');
    const chk = e.target.closest('[data-check]');
    if (del) {
      rows.splice(Number(del.dataset.del), 1);
      if (!rows.length) rows.push(blankRow(kind));
      draw();
    } else if (chk) {
      const r = rows[Number(chk.dataset.check)];
      r.done = !r.done;
      if (r.done) restStart();
      draw();
    } else if (e.target.closest('[data-add-set]')) {
      const prev = rows[rows.length - 1] || blankRow(kind);
      rows.push({ reps: prev.reps, weight: prev.weight, done: false });
      draw();
    } else if (e.target.closest('[data-plates]')) {
      openPlates((rows[lastIdx] && rows[lastIdx].weight) || (rows[0] && rows[0].weight));
    }
  });
}

// ---------- Vista: Ejercicios ----------
function viewExercises() {
  const q = state.search.trim().toLowerCase();
  const place = store.get('exPlace', '');
  const list = state.exercises.filter((e) => {
    const x = !e.custom && window.Biblioteca.how(e.name);
    return (state.filter === 'Todos' || e.muscle_group === state.filter) && e.name.toLowerCase().includes(q) && (!place || !x || x[place]);
  });
  const recent = q || state.filter !== 'Todos' ? [] : state.exercises.filter((e) => e.last_used)
    .sort((a, b) => new Date(b.last_used) - new Date(a.last_used)).slice(0, 6);

  $('#view').innerHTML = `
    <div class="view-head"><h2>Ejercicios</h2><span class="muted">Toca uno para apuntar tus series</span></div>
    ${recent.length ? `<h3>Recientes</h3><div class="filters">${recent.map((e) => `<button class="chip" data-ex="${e.id}">${plate(e.muscle_group)}${esc(e.name)}</button>`).join('')}</div>` : ''}
    <label class="search"><span class="muted">Lugar</span>
      <select id="ex-place">${[['', 'Casa y gimnasio'], ['C', 'Casa'], ['G', 'Gimnasio']].map(([v, l]) => `<option value="${v}"${v === place ? ' selected' : ''}>${l}</option>`).join('')}</select>
    </label>
    <div class="filters">
      <button class="chip all" data-f="Todos" aria-pressed="${state.filter === 'Todos'}">Todos</button>
      ${GROUPS.map((g) => `<button class="chip" data-f="${g}" aria-pressed="${state.filter === g}">${plate(g)}${g}</button>`).join('')}
    </div>
    <label class="search"><span class="muted">Buscar</span>
      <input id="ex-search" type="search" placeholder="Press de banca, sentadilla…" value="${esc(state.search)}">
    </label>
    ${
      list.length
        ? `<ul class="list">${list
            .map(
              (e) => `<li><button class="row" data-ex="${e.id}">${plate(e.muscle_group)}
                <span class="name">${esc(e.name)}</span><span class="meta">${esc(e.muscle_group)}${e.subgroup ? ' · ' + esc(e.subgroup) : ''}${e.kind && e.kind !== 'reps' ? ' · ' + KIND_SHORT[e.kind] : ''}${e.custom ? ' · tuyo' : ''}</span></button></li>`
            )
            .join('')}</ul>`
        : '<div class="empty">No hay ejercicios con ese filtro.</div>'
    }
    <form class="add-ex" id="add-ex">
      <label>¿No está el tuyo? Añade un ejercicio
        <input name="name" placeholder="Nombre del ejercicio" maxlength="80" required>
      </label>
      <label style="max-width:160px">Grupo
        <select name="group">${GROUPS.map((g) => `<option>${g}</option>`).join('')}</select>
      </label>
      <label style="max-width:200px" id="sub-wrap" hidden>Subgrupo
        <select name="subgroup"></select>
      </label>
      <label style="max-width:200px">Tipo
        <select name="kind">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      </label>
      <button class="btn" type="submit">Añadir ejercicio</button>
    </form>`;

  document.querySelectorAll('[data-f]').forEach((b) =>
    b.addEventListener('click', () => {
      state.filter = b.dataset.f;
      viewExercises();
    })
  );
  $('#ex-place').addEventListener('change', (e) => {
    store.set('exPlace', e.target.value);
    viewExercises();
  });
  const s = $('#ex-search');
  s.addEventListener('input', () => {
    state.search = s.value;
    const pos = s.selectionStart;
    viewExercises();
    const n = $('#ex-search');
    n.focus();
    n.setSelectionRange(pos, pos);
  });
  document.querySelectorAll('[data-ex]').forEach((b) =>
    b.addEventListener('click', () => {
      const ex = state.exercises.find((e) => e.id === Number(b.dataset.ex));
      openLogger(ex);
    })
  );
  // El selector de subgrupo solo aparece en los grupos que se subdividen
  const syncSub = () => {
    const f = $('#add-ex').elements;
    const opts = SUBGROUPS[f.group.value];
    $('#sub-wrap').hidden = !opts;
    f.subgroup.innerHTML = opts ? '<option value="">Sin especificar</option>' + opts.map((o) => `<option>${o}</option>`).join('') : '';
  };
  $('#add-ex').elements.group.addEventListener('change', syncSub);
  syncSub();
  $('#add-ex').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const ex = await api('/exercises', { method: 'POST', body: { name: f.elements.name.value, muscle_group: f.elements.group.value, kind: f.elements.kind.value, subgroup: f.elements.subgroup.value || null } });
      state.exercises.push(ex);
      state.exercises.sort((a, b) => a.muscle_group.localeCompare(b.muscle_group) || a.name.localeCompare(b.name));
      toast('Ejercicio añadido');
      viewExercises();
    } catch (err) {
      toast(err.message, true);
    }
  });
}

// ---------- Ventana para apuntar series de un ejercicio ----------
async function openLogger(ex, routineId = null, targetSets = 0, targetReps = '') {
  const dlg = $('#logger');
  const full = state.exercises.find((e) => e.id === ex.id) || ex;
  const kind = full.kind || ex.kind || 'reps';
  let history;
  try {
    history = await api(`/exercises/${ex.id}/history`);
  } catch (err) {
    toast(err.message, true);
    return;
  }
  const rows = initialRows(history, targetSets, kind);

  dlg.innerHTML = `
    <div class="dlg-head">${plate(ex.muscle_group)}<h3>${esc(ex.name)}</h3>
      <button class="x" id="dlg-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      ${full.custom ? `<label class="kind-pick">Tipo de ejercicio
        <select id="dlg-kind">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${k === kind ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
      ${full.custom && SUBGROUPS[full.muscle_group] ? `<label class="kind-pick">Subgrupo muscular
        <select id="dlg-sub"><option value="">Sin especificar</option>${SUBGROUPS[full.muscle_group].map((o) => `<option${o === full.subgroup ? ' selected' : ''}>${o}</option>`).join('')}</select></label>` : ''}
      ${lastBlock(history, targetReps ? parseRange(targetReps) : undefined, kind)}
      ${howBlock(ex.name)}
      ${prefsBlock(ex.id, kind)}
      <div id="dlg-editor"></div>
      <div class="rest" data-rest></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" id="dlg-cancel" type="button">Cancelar</button>
      <button class="btn btn-primary" id="dlg-save" type="button">Guardar series</button>
    </div>`;

  mountSetEditor($('#dlg-editor', dlg), rows, kind);
  bindPrefs(dlg);
  mountRecs($('[data-recs]', dlg), { history, range: targetReps ? parseRange(targetReps) : undefined, sets: targetSets, kind, rows });
  $('#dlg-close', dlg).onclick = $('#dlg-cancel', dlg).onclick = () => dlg.close();

  const ks = $('#dlg-kind', dlg);
  if (ks) {
    ks.onchange = async () => {
      try {
        const upd = await api(`/exercises/${ex.id}`, { method: 'PUT', body: { kind: ks.value } });
        full.kind = upd.kind;
        toast('Tipo de ejercicio cambiado');
        openLogger(ex, routineId, targetSets, targetReps);
      } catch (err) {
        toast(err.message, true);
        ks.value = kind;
      }
    };
  }

  const sg = $('#dlg-sub', dlg);
  if (sg) {
    sg.onchange = async () => {
      try {
        const upd = await api(`/exercises/${ex.id}`, { method: 'PUT', body: { subgroup: sg.value || null } });
        full.subgroup = upd.subgroup;
        toast('Subgrupo guardado');
      } catch (err) {
        toast(err.message, true);
        sg.value = full.subgroup || '';
      }
    };
  }

  $('#dlg-save', dlg).onclick = async () => {
    const btn = $('#dlg-save', dlg);
    btn.disabled = true;
    try {
      const r = await api('/logs', {
        method: 'POST',
        body: { exercise_id: ex.id, routine_id: routineId, sets: rows },
      });
      dlg.close();
      recordsToast(r.records, `${r.sets} ${r.sets === 1 ? (kind === 'cardio' ? 'tramo guardado' : 'serie guardada') : (kind === 'cardio' ? 'tramos guardados' : 'series guardadas')}`);
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };

  if (!dlg.open) dlg.showModal();
  renderRest();
}

// ---------- Vista: Mis rutinas ----------
function routineCard(r, { suggested = false } = {}) {
  return `<article class="card">
    <div class="card-head">
      <h3>${esc(r.name)}</h3>
      ${
        suggested
          ? `<button class="btn btn-primary btn-small" data-copy="${r.id}">Añadir a mis rutinas</button>`
          : `<div class="btns">
              <button class="btn btn-primary btn-small" data-train="${r.id}">Entrenar</button>
              <button class="btn btn-small" data-edit="${r.id}">Editar</button>
              <button class="btn btn-danger btn-small" data-del-routine="${r.id}">Borrar</button>
            </div>`
      }
    </div>
    ${r.description ? `<p class="card-desc">${esc(r.description)}</p>` : ''}
    <ul class="list">
      ${r.exercises
        .map((e) =>
          suggested
            ? `<li><div class="row">${plate(e.muscle_group)}<span class="name">${esc(e.name)}</span>
                <span class="target">${e.target_sets} × ${esc(e.target_reps)}</span></div></li>`
            : `<li><button class="row" data-routine="${r.id}" data-ex="${e.exercise_id}">${plate(e.muscle_group)}
                <span class="name">${esc(e.name)}</span><span class="target">${e.target_sets} × ${esc(e.target_reps)}</span></button></li>`
        )
        .join('')}
    </ul>
  </article>`;
}

function viewRoutines() {
  if (state.session) {
    viewSession();
    return;
  }
  const b = state.builder;
  $('#view').innerHTML = `
    <div class="view-head"><h2>Mis rutinas</h2>
      ${b ? '' : '<button class="btn btn-primary" id="new-routine">Crear rutina</button>'}</div>
    ${b ? builderHtml() : ''}
    ${
      state.routines.length
        ? `<div class="cards">${state.routines.map((r) => routineCard(r)).join('')}</div>`
        : b
        ? ''
        : `<div class="empty">Todavía no tienes rutinas.<br>Crea una o copia una de las <button class="link" id="go-sug">sugeridas</button>.</div>`
    }`;

  if (!b) {
    $('#new-routine')?.addEventListener('click', () => {
      state.builder = { name: '', items: [], q: '' };
      viewRoutines();
    });
    $('#go-sug')?.addEventListener('click', () => {
      state.tab = 'suggested';
      render();
    });
  } else {
    bindBuilder();
  }

  document.querySelectorAll('[data-train]').forEach((btn) =>
    btn.addEventListener('click', () => {
      startSession(state.routines.find((r) => r.id === Number(btn.dataset.train)));
    })
  );
  document.querySelectorAll('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const r = state.routines.find((x) => x.id === Number(btn.dataset.edit));
      state.builder = {
        id: r.id,
        name: r.name,
        q: '',
        items: r.exercises.map((e) => ({
          exercise_id: e.exercise_id,
          name: e.name,
          muscle_group: e.muscle_group,
          sets: e.target_sets,
          reps: e.target_reps,
        })),
      };
      viewRoutines();
      window.scrollTo({ top: 0 });
    })
  );
  document.querySelectorAll('[data-routine]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const r = state.routines.find((x) => x.id === Number(btn.dataset.routine));
      const item = r.exercises.find((e) => e.exercise_id === Number(btn.dataset.ex));
      openLogger({ id: item.exercise_id, name: item.name, muscle_group: item.muscle_group, kind: item.kind }, r.id, item.target_sets, item.target_reps);
    })
  );
  document.querySelectorAll('[data-del-routine]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('¿Borrar esta rutina? Tu historial de series se conserva.')) return;
      try {
        await api(`/routines/${btn.dataset.delRoutine}`, { method: 'DELETE' });
        state.routines = state.routines.filter((r) => r.id !== Number(btn.dataset.delRoutine));
        toast('Rutina borrada');
        viewRoutines();
      } catch (err) {
        toast(err.message, true);
      }
    })
  );
}

function builderHtml() {
  const b = state.builder;
  const q = b.q.trim().toLowerCase();
  const picked = new Set(b.items.map((i) => i.exercise_id));
  const options = state.exercises.filter((e) => !picked.has(e.id) && e.name.toLowerCase().includes(q));
  return `<section class="builder">
    <h3>${b.id ? 'Editar rutina' : 'Nueva rutina'}</h3>
    <label>Nombre
      <input id="b-name" maxlength="80" placeholder="Ej.: Lunes pecho y tríceps" value="${esc(b.name)}">
    </label>
    <div><b>Ejercicios elegidos</b></div>
    <div class="chosen">
      ${
        b.items.length
          ? `<ul class="list" style="border:0">${b.items
              .map(
                (it, i) => `<li><div class="row">${plate(it.muscle_group)}
                  <span class="name">${esc(it.name)}</span>
                  <input class="mini" data-bi="${i}" data-bk="sets" inputmode="numeric" value="${esc(it.sets)}" aria-label="Series de ${esc(it.name)}">
                  <span>×</span>
                  <input class="mini wide" data-bi="${i}" data-bk="reps" value="${esc(it.reps)}" aria-label="Repeticiones de ${esc(it.name)}">
                  <button class="x" data-up="${i}" type="button" aria-label="Subir">↑</button>
                  <button class="x" data-down="${i}" type="button" aria-label="Bajar">↓</button>
                  <button class="x" data-rm="${i}" type="button" aria-label="Quitar">✕</button></div></li>`
              )
              .join('')}</ul>`
          : '<p class="muted">Aún no has elegido ninguno. Búscalos abajo y tócalos para añadirlos.</p>'
      }
    </div>
    <label style="margin-top:14px">Buscar ejercicio
      <input id="b-search" type="search" placeholder="Escribe para filtrar" value="${esc(b.q)}">
    </label>
    <div class="picker"><ul class="list" style="border:0">
      ${
        options
          .map(
            (e) => `<li><button class="row" data-pick="${e.id}" type="button">${plate(e.muscle_group)}
            <span class="name">${esc(e.name)}</span><span class="meta">${esc(e.muscle_group)}</span></button></li>`
          )
          .join('') || '<li><div class="row muted">No hay más ejercicios con ese nombre.</div></li>'
      }
    </ul></div>
    <div class="actions">
      <button class="btn" id="b-cancel" type="button">Cancelar</button>
      <button class="btn btn-primary" id="b-save" type="button">${b.id ? 'Guardar cambios' : 'Guardar rutina'}</button>
    </div>
  </section>`;
}

function bindBuilder() {
  const b = state.builder;
  const redraw = (focusId, pos) => {
    viewRoutines();
    if (focusId) {
      const el = $('#' + focusId);
      el.focus();
      if (pos !== undefined) el.setSelectionRange(pos, pos);
    }
  };

  $('#b-name').addEventListener('input', (e) => (b.name = e.target.value));
  $('#b-search').addEventListener('input', (e) => {
    b.q = e.target.value;
    redraw('b-search', e.target.selectionStart);
  });
  document.querySelectorAll('[data-bi]').forEach((inp) =>
    inp.addEventListener('input', () => {
      b.items[inp.dataset.bi][inp.dataset.bk] = inp.value;
    })
  );
  document.querySelectorAll('[data-pick]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const e = state.exercises.find((x) => x.id === Number(btn.dataset.pick));
      b.items.push({ exercise_id: e.id, name: e.name, muscle_group: e.muscle_group, sets: 3, reps: '8-12' });
      redraw();
    })
  );
  document.querySelectorAll('[data-rm]').forEach((btn) =>
    btn.addEventListener('click', () => {
      b.items.splice(Number(btn.dataset.rm), 1);
      redraw();
    })
  );
  document.querySelectorAll('[data-up]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.up);
      if (i > 0) [b.items[i - 1], b.items[i]] = [b.items[i], b.items[i - 1]];
      redraw();
    })
  );
  document.querySelectorAll('[data-down]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.down);
      if (i < b.items.length - 1) [b.items[i + 1], b.items[i]] = [b.items[i], b.items[i + 1]];
      redraw();
    })
  );
  $('#b-cancel').addEventListener('click', () => {
    state.builder = null;
    viewRoutines();
  });
  $('#b-save').addEventListener('click', async () => {
    const body = {
      name: b.name,
      exercises: b.items.map((i) => ({ exercise_id: i.exercise_id, target_sets: i.sets, target_reps: i.reps })),
    };
    try {
      if (b.id) await api(`/routines/${b.id}`, { method: 'PUT', body });
      else await api('/routines', { method: 'POST', body });
      state.routines = await api('/routines');
      state.builder = null;
      toast(b.id ? 'Rutina actualizada' : 'Rutina guardada');
      viewRoutines();
    } catch (err) {
      toast(err.message, true);
    }
  });
}

// ---------- Entrenar una rutina de seguido ----------
function startSession(routine) {
  state.session = { routine, i: 0, rows: {}, hist: {}, saved: {}, skipped: {}, finished: false };
  updateAwake();
  goto('routines');
}

async function viewSession() {
  const s = state.session;
  if (s.finished) return viewSummary();
  const r = s.routine;
  const n = r.exercises.length;
  const i = s.i;
  const ex = r.exercises[i];
  const kind = exKind(ex.exercise_id, ex.kind);

  if (!s.hist[i]) {
    $('#view').innerHTML = '<p class="muted">Cargando…</p>';
    try {
      s.hist[i] = await api(`/exercises/${ex.exercise_id}/history`);
    } catch (err) {
      if (state.session !== s) return;
      toast(err.message, true);
      s.hist[i] = [];
    }
    if (state.session !== s || s.i !== i) return;
  }
  if (!s.rows[i]) s.rows[i] = initialRows(s.hist[i], ex.target_sets, kind);
  const saved = s.saved[i];
  const isLast = i === n - 1;

  $('#view').innerHTML = `
    <div class="view-head">
      <div><h2>${esc(r.name)}</h2><span class="muted">Ejercicio ${i + 1} de ${n}</span></div>
      <button class="link" id="s-exit" type="button">Salir del entreno</button>
    </div>
    <div class="steps">${r.exercises
      .map(
        (e, k) => `<button class="step${k === i ? ' now' : ''}${s.saved[k] ? ' ok' : ''}${s.skipped[k] ? ' skip' : ''}"
          data-step="${k}" type="button" aria-label="${esc(e.name)}"${k === i ? ' aria-current="step"' : ''}></button>`
      )
      .join('')}</div>
    <section class="card">
      <div class="card-head session-head">${plate(ex.muscle_group)}<h3>${esc(ex.name)}</h3>
        <span class="target">Objetivo ${ex.target_sets} × ${esc(ex.target_reps)}</span></div>
      <div class="session-body">
        ${lastBlock(s.hist[i], parseRange(ex.target_reps), kind)}
        ${howBlock(ex.name)}
        ${prefsBlock(ex.exercise_id, kind)}
        ${saved ? `<div class="last"><b>Guardado.</b> ${esc(fmtSets(saved, kind))}</div>` : '<div id="s-editor"></div>'}
        <div class="rest" data-rest></div>
      </div>
    </section>
    <div class="nav-actions">
      <button class="btn" id="s-prev" type="button"${i === 0 ? ' disabled' : ''}>Anterior</button>
      <span class="spacer"></span>
      ${
        saved
          ? `<button class="btn btn-primary" id="s-next" type="button">${isLast ? 'Terminar' : 'Siguiente'}</button>`
          : `<button class="btn" id="s-skip" type="button">Saltar</button>
             <button class="btn btn-primary" id="s-save" type="button">${isLast ? 'Guardar y terminar' : 'Guardar y siguiente'}</button>`
      }
    </div>`;

  if (!saved) {
    mountSetEditor($('#s-editor'), s.rows[i], kind);
    mountRecs($('#view [data-recs]'), { history: s.hist[i], range: parseRange(ex.target_reps), sets: ex.target_sets, kind, rows: s.rows[i] });
  }
  bindPrefs($('#view'));
  renderRest();

  const next = () => {
    if (state.session !== s) return;
    if (s.i < n - 1) s.i++;
    else {
      s.finished = true;
      updateAwake();
    }
    viewSession();
    window.scrollTo({ top: 0 });
  };

  $('#s-exit').onclick = () => {
    if (!confirm('¿Salir del entreno? Lo que no hayas guardado se perderá.')) return;
    state.session = null;
    updateAwake();
    viewRoutines();
  };
  document.querySelectorAll('[data-step]').forEach(
    (b) =>
      (b.onclick = () => {
        s.i = Number(b.dataset.step);
        viewSession();
      })
  );
  $('#s-prev').onclick = () => {
    s.i--;
    viewSession();
  };
  $('#s-next')?.addEventListener('click', next);
  $('#s-skip')?.addEventListener('click', () => {
    s.skipped[i] = true;
    next();
  });
  $('#s-save')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const result = await api('/logs', {
        method: 'POST',
        body: { exercise_id: ex.exercise_id, routine_id: r.id, sets: s.rows[i] },
      });
      s.saved[i] = cleanSets(s.rows[i]);
      delete s.skipped[i];
      recordsToast(result.records, 'Ejercicio guardado');
      next();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });
}

function viewSummary() {
  const s = state.session;
  const r = s.routine;
  const items = r.exercises.map((e, k) => ({ e, sets: s.saved[k] }));
  const doneN = items.filter((d) => d.sets).length;
  const setsN = items.reduce((a, d) => a + (d.sets ? d.sets.filter((t) => !t.warmup).length : 0), 0);
  // Solo cuentan los ejercicios de fuerza con kg (no tiempo, cardio ni asistidos)
  const volume = items.reduce((a, d) => a + (d.sets && exKind(d.e.exercise_id, d.e.kind) === 'reps' ? d.sets.reduce((x, t) => x + (t.warmup ? 0 : t.reps * t.weight), 0) : 0), 0);

  $('#view').innerHTML = `
    <div class="view-head"><div><h2>¡Entreno completado!</h2><span class="muted">${esc(r.name)}</span></div></div>
    <div class="stats">
      <div class="stat"><b>${doneN}/${r.exercises.length}</b><span>ejercicios</span></div>
      <div class="stat"><b>${setsN}</b><span>series</span></div>
      <div class="stat"><b>${Math.round(volume).toLocaleString('es-ES')}</b><span>kg movidos</span></div>
    </div>
    <ul class="list">${items
      .map(
        (d) => `<li><div class="row">${plate(d.e.muscle_group)}
          <div class="name">${esc(d.e.name)}<div class="sets-text">${d.sets ? esc(fmtSets(d.sets, exKind(d.e.exercise_id, d.e.kind))) : 'Saltado'}</div></div></div></li>`
      )
      .join('')}</ul>
    <div class="nav-actions"><span class="spacer"></span>
      <button class="btn btn-primary" id="s-done" type="button">Volver a mis rutinas</button></div>`;
  $('#s-done').onclick = () => {
    state.session = null;
    updateAwake();
    viewRoutines();
  };
  renderRest();
}

// ---------- Vista: Sugeridas ----------
function viewSuggested() {
  $('#view').innerHTML = `
    <div class="view-head"><h2>Rutinas sugeridas</h2><span class="muted">Cópialas y úsalas como tuyas</span></div>
    <div class="cards">${state.suggested.map((r) => routineCard(r, { suggested: true })).join('')}</div>`;

  document.querySelectorAll('[data-copy]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/routines/${btn.dataset.copy}/copy`, { method: 'POST' });
        state.routines = await api('/routines');
        toast('Añadida a Mis rutinas');
      } catch (err) {
        toast(err.message, true);
      }
      btn.disabled = false;
    })
  );
}
// ---------- Gráficas (SVG propio, sin librerías) ----------
const CH = { ink: '#14212a', muted: '#566771', line: '#c9d2d8', accent: '#1f5fbf', gold: '#e6b422', ok: '#2e8b57' };
const EPLEY_MAX_REPS = 12;
// 1RM estimado (Epley): peso × (1 + reps/30). Solo con peso > 0 y hasta 12 repeticiones.
const epley = (w, r) => (w > 0 && r >= 1 && r <= EPLEY_MAX_REPS ? (r === 1 ? w : w * (1 + r / 30)) : null);
const fmt1 = (n) => fmtKg(Math.round(n * 10) / 10);
const fmtInt = (n) => Math.round(n).toLocaleString('es-ES');
const fmtTick = (t) => (Math.abs(t) >= 1000 ? `${fmtKg(Math.round(t / 100) / 10)}k` : fmtKg(t));
const DOW = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const dayKey = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const startOfDay = (d) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};
const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const weekStart = (d) => addDays(startOfDay(d), -((new Date(d).getDay() + 6) % 7)); // lunes
const monthShort = (d) => new Date(d).toLocaleDateString('es-ES', { month: 'short' }).replace('.', '');
const fmtDay = (iso) => {
  const d = startOfDay(iso);
  const today = startOfDay(new Date());
  const diff = Math.round((today - d) / 86400000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  const o = { weekday: 'long', day: 'numeric', month: 'long' };
  if (d.getFullYear() !== today.getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString('es-ES', o);
};

function niceScale(min, max, n = 4) {
  if (max <= min) max = min + 1;
  const raw = (max - min) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step + 1e-9) * step;
  const hi = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 1000; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}

const chartBox = (title, inner, readout, note = '') =>
  `<figure class="chart"><figcaption>${title}</figcaption>${inner}
    <div class="chart-readout" aria-live="polite">${esc(readout)}</div>${note ? `<p class="chart-note">${note}</p>` : ''}</figure>`;

// Pulsar, pasar el ratón o enfocar un punto muestra su valor debajo de la gráfica
function chartTip(e) {
  const t = e.target.closest && e.target.closest('[data-tip]');
  if (!t) return;
  const box = t.closest('.chart');
  if (!box) return;
  box.querySelector('.chart-readout').textContent = t.dataset.tip;
  box.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
  t.classList.add('sel');
}
['click', 'mouseover', 'focusin'].forEach((ev) => document.addEventListener(ev, chartTip));

function lineChart(pts, aria, opts = {}) {
  const W = 360, H = 190, L = 40, R = 14, T = 14, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const ys = pts.flatMap((p) => (p.r != null ? [p.y, p.r] : [p.y]));
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max((hi - lo) * 0.2, hi * 0.04, 1);
  const sc = niceScale(Math.max(0, lo - pad), hi + pad, 4);
  // Si los puntos traen "x" (una fecha), el eje respeta los huecos entre ellos
  const timed = pts.length > 1 && pts.every((p) => typeof p.x === 'number') && pts[pts.length - 1].x > pts[0].x;
  const X = (i) =>
    pts.length === 1 ? L + iw / 2
    : timed ? L + ((pts[i].x - pts[0].x) / (pts[pts.length - 1].x - pts[0].x)) * iw
    : L + (i * iw) / (pts.length - 1);
  const Y = (v) => T + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const grid = sc.ticks
    .map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" class="c-grid"/>
      <text x="${L - 6}" y="${(Y(t) + 4).toFixed(1)}" class="c-tick" text-anchor="end">${fmtTick(t)}</text>`)
    .join('');
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(' ');
  const area = pts.length > 1
    ? `<path d="${path} L${X(pts.length - 1).toFixed(1)} ${T + ih} L${X(0).toFixed(1)} ${T + ih} Z" class="c-area"/>` : '';
  const raw = pts.map((p, i) => (p.r != null ? `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.r).toFixed(1)}" r="2.6" class="c-raw"/>` : '')).join('');
  const showAll = opts.dots !== false && pts.length <= 30;
  const dots = pts.map((p, i) => {
    const last = i === pts.length - 1;
    if (!showAll && !p.pr && !last) return '';
    if (p.pr) return `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="5.5" class="c-pr"/>`;
    return `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${last ? 4.5 : 3}" class="c-dot${last ? ' last' : ''}"/>`;
  }).join('');
  const hits = pts.map((p, i) =>
    `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="11" class="c-hit-dot" data-tip="${esc(p.tip)}" tabindex="0"/>`).join('');
  let mid = Math.floor((pts.length - 1) / 2);
  if (timed) {
    const target = (pts[0].x + pts[pts.length - 1].x) / 2;
    mid = pts.reduce((b, p, i) => (Math.abs(p.x - target) < Math.abs(pts[b].x - target) ? i : b), 0);
  }
  const idx = [...new Set([0, mid, pts.length - 1])];
  const xl = idx.map((i) => {
    const anchor = pts.length === 1 ? 'middle' : i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle';
    return `<text x="${X(i).toFixed(1)}" y="${H - 8}" class="c-tick" text-anchor="${anchor}">${esc(pts[i].label)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${grid}${area}
    <path d="${path}" class="c-line"/>${raw}${dots}${xl}${hits}</svg>`;
}

function barChart(items, aria, { color = CH.accent } = {}) {
  const W = 360, H = 170, L = 36, R = 8, T = 12, B = 26;
  const iw = W - L - R, ih = H - T - B;
  const sc = niceScale(0, Math.max(...items.map((i) => i.v), 1), 4);
  const slot = iw / items.length;
  const bw = Math.min(slot * 0.68, 34);
  const Y = (v) => T + ih - (v / sc.hi) * ih;
  const grid = sc.ticks
    .map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" class="c-grid"/>
      <text x="${L - 6}" y="${(Y(t) + 4).toFixed(1)}" class="c-tick" text-anchor="end">${fmtTick(t)}</text>`)
    .join('');
  const every = Math.max(1, Math.ceil(items.length / Math.floor(iw / 40)));
  const bars = items.map((it, i) => {
    const x = L + slot * i;
    const h = Math.max((it.v / sc.hi) * ih, it.v > 0 ? 2 : 0);
    const lab = (items.length - 1 - i) % every === 0
      ? `<text x="${(x + slot / 2).toFixed(1)}" y="${H - 8}" class="c-tick" text-anchor="middle">${esc(it.label)}</text>` : '';
    return `<rect x="${(x + (slot - bw) / 2).toFixed(1)}" y="${(T + ih - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${it.color || color}"/>
      <rect x="${x.toFixed(1)}" y="${T}" width="${slot.toFixed(1)}" height="${ih}" class="c-hit" data-tip="${esc(it.tip)}" tabindex="0"/>${lab}`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${grid}${bars}</svg>`;
}

function donut(parts, centerTop, centerBottom, aria) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const R = 50, C = 2 * Math.PI * R;
  let acc = 0;
  const segs = parts.map((p) => {
    const len = (p.value / total) * C;
    const s = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${p.color}" stroke-width="22" class="c-seg"
      stroke-dasharray="${Math.max(len - 1.5, 0.5).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}"
      transform="rotate(-90 70 70)" data-tip="${esc(p.tip)}" tabindex="0"/>`;
    acc += len;
    return s;
  }).join('');
  return `<svg viewBox="0 0 140 140" role="img" aria-label="${esc(aria)}">${segs}
    <text x="70" y="70" text-anchor="middle" class="c-big">${esc(centerTop)}</text>
    <text x="70" y="88" text-anchor="middle" class="c-tick">${esc(centerBottom)}</text></svg>`;
}

function heatmap(days, weeks = 20) {
  const cell = 13, gap = 3, L = 18, T = 18;
  const today = startOfDay(new Date());
  const start = addDays(weekStart(today), -(weeks - 1) * 7);
  const W = L + weeks * (cell + gap), H = T + 7 * (cell + gap);
  let maxV = 0;
  for (const d of days.values()) maxV = Math.max(maxV, d.v);
  const colors = ['#e4eaee', '#bcd0ef', '#82a8e2', '#4a7fd2', '#1f5fbf'];
  let cells = '', months = '', trained = 0;
  for (let w = 0; w < weeks; w++) {
    const first = addDays(start, w * 7);
    if (first.getDate() <= 7) months += `<text x="${L + w * (cell + gap)}" y="11" class="c-tick">${monthShort(first)}</text>`;
    for (let d = 0; d < 7; d++) {
      const date = addDays(first, d);
      if (date > today) continue;
      const info = days.get(dayKey(date));
      let lvl = 0;
      if (info) {
        trained++;
        const r = maxV ? info.v / maxV : 0;
        lvl = r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
      }
      const label = date.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
      const tip = info
        ? `${label} · ${info.n} ejercicio${info.n === 1 ? '' : 's'} · ${info.s} series · ${fmtInt(info.v)} kg`
        : `${label} · descanso`;
      cells += `<rect x="${L + w * (cell + gap)}" y="${T + d * (cell + gap)}" width="${cell}" height="${cell}" rx="2.5"
        fill="${colors[lvl]}" class="c-cell${dayKey(date) === dayKey(today) ? ' today' : ''}" data-tip="${esc(tip)}" tabindex="0"/>`;
    }
  }
  const rows = [0, 2, 4].map((d) => `<text x="0" y="${T + d * (cell + gap) + 10}" class="c-tick">${DOW[d]}</text>`).join('');
  const legend = colors.map((c) => `<i style="background:${c}"></i>`).join('');
  return {
    svg: `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Días entrenados en las últimas ${weeks} semanas">${months}${rows}${cells}</svg>
      <div class="heat-legend"><span>Menos</span>${legend}<span>Más</span></div>`,
    trained,
  };
}

function spark(vals) {
  if (vals.length < 2) return '<svg class="spark" aria-hidden="true"></svg>';
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * 100).toFixed(1)},${(24 - ((v - lo) / span) * 20).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" vector-effect="non-scaling-stroke"/></svg>`;
}

// ---------- Vista: Mis récords ----------
const rec = { data: [], q: '', group: 'Todos', sub: '', minReps: 1, days: 0, sort: 'e1rm' };

// Ejercicios que pasan el filtro de grupo y subgrupo
const recInGroup = () =>
  rec.data.filter((r) => (rec.group === 'Todos' || r.muscle_group === rec.group) && (!rec.sub || r.subgroup === rec.sub));

// Lista de arriba: peso máximo por ejercicio según repeticiones mínimas y periodo
function recMaxes() {
  const since = rec.days ? Date.now() - rec.days * 86400000 : 0;
  const weighted = [], other = [];
  for (const r of recInGroup()) {
    const sessions = r.sessions.filter((s) => new Date(s.date) >= since);
    if (!sessions.length) continue;
    if (r.sessions.some((s) => s.loads.length)) {
      let best = null;
      for (const s of sessions)
        for (const [weight, reps] of s.loads)
          if (reps >= rec.minReps && (!best || weight > best.weight || (weight === best.weight && reps > best.reps)))
            best = { r, weight, reps, date: s.date };
      if (best) weighted.push(best);
    } else {
      // Sin carga: tiempo, cardio, peso corporal (o asistidas sin peso corporal apuntado)
      const top = (key) => sessions.reduce((a, s) => (s[key] > a[key] ? s : a));
      let value, date;
      if (r.kind === 'time') { const s = top('maxSet'); value = fmtDur(s.maxSet); date = s.date; }
      else if (r.kind === 'cardio') { const s = top('totalReps'); value = `${s.totalReps} min`; date = s.date; }
      else if (r.kind === 'assisted') {
        const s = sessions.reduce((a, x) => (x.assist < a.assist ? x : a));
        value = `${fmtKg(s.assist)} kg ayuda`; date = s.date;
      } else { const s = top('maxSet'); value = `${s.maxSet} reps`; date = s.date; }
      other.push({ r, value, date });
    }
  }
  weighted.sort((a, b) => b.weight - a.weight || b.reps - a.reps);
  other.sort((a, b) => a.r.name.localeCompare(b.r.name, 'es'));
  return { weighted, other };
}

const recDate = (d) => new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
const recRow = (r, detail, value) => `<button class="mx-row" type="button" data-rx="${r.exercise_id}">
  ${plate(r.muscle_group)}<span class="mx-name">${esc(r.name)}<small>${detail}</small></span><b>${value}</b></button>`;

function recGoalsHtml() {
  const rows = state.exercises
    .filter((e) => e.kind === 'reps' && Number(String((state.prefs.exercises[e.id] || {}).goal || '').replace(',', '.')) > 0)
    .filter((e) => (rec.group === 'Todos' || e.muscle_group === rec.group) && (!rec.sub || e.subgroup === rec.sub))
    .map((e) => {
      const goal = Number(String(state.prefs.exercises[e.id].goal).replace(',', '.'));
      const r = rec.data.find((x) => x.exercise_id === e.id);
      const best = r ? Math.max(0, ...r.sessions.flatMap((s) => s.loads.map((l) => l[0]))) : 0;
      return { e, goal, best, pct: Math.min(best / goal, 1) };
    })
    .sort((a, b) => b.pct - a.pct);
  if (!rows.length) return '';
  return `<section class="mx"><h3>Objetivos</h3>${rows.map(({ e, goal, best, pct }) => `<div class="goal">
    <div><span>${plate(e.muscle_group)}${esc(e.name)}</span><b>${fmtKg(best)} / ${fmtKg(goal)} kg</b></div>
    <progress max="1" value="${pct}" aria-label="Objetivo de ${esc(e.name)}"></progress>
    <small>${best >= goal ? '✅ Conseguido' : `Te faltan ${fmtKg(Math.round((goal - best) * 100) / 100)} kg`}</small></div>`).join('')}</section>`;
}

function recMaxHtml() {
  const { weighted, other } = recMaxes();
  const detail = (x) => `${x.reps} ${x.reps === 1 ? 'rep' : 'reps'} · ${recDate(x.date)}${x.r.kind === 'assisted' ? ' · carga real' : ''}`;
  const [first, ...rest] = weighted;
  const main = first
    ? `<button class="mx-top" type="button" data-rx="${first.r.exercise_id}">
        <b>${fmtKg(first.weight)} kg</b><span>${plate(first.r.muscle_group)}${esc(first.r.name)}</span><small>${detail(first)}</small></button>
       ${rest.map((x) => recRow(x.r, detail(x), `${fmtKg(x.weight)} kg`)).join('')}`
    : '<p class="muted">No hay series con peso para estos filtros.</p>';
  return `${recGoalsHtml()}<section class="mx"><h3>Peso máximo levantado</h3>${main}</section>
    ${other.length ? `<section class="mx"><h3>Sin peso</h3>${other.map((x) => recRow(x.r, recDate(x.date), x.value)).join('')}</section>` : ''}`;
}

function recHeadline(r) {
  if (r.kind === 'time') return { label: 'Serie más larga', value: fmtDur(r.maxReps) };
  if (r.kind === 'cardio') return { label: 'Sesión más larga', value: `${r.bestDur} min` };
  if (r.e1rm !== null) return { label: r.kind === 'assisted' ? '1RM estimado (carga real)' : '1RM estimado', value: `${fmt1(r.e1rm)} kg` };
  if (r.kind === 'assisted') return { label: 'Menor ayuda', value: `${fmtKg(r.minAssist)} kg` };
  if (r.maxWeight > 0) return { label: 'Peso máximo', value: `${fmtKg(r.maxWeight)} kg` };
  return { label: 'Máx. repeticiones', value: `${r.maxReps}` };
}
const recUnit = (r) => (r.kind === 'time' ? 's' : r.kind === 'cardio' ? 'min' : 'kg');
const recDelta = (r) => {
  if (r.kind === 'time' || r.kind === 'cardio') {
    return r.bestMetric !== null && r.firstMetric !== null ? Math.round((r.bestMetric - r.firstMetric) * 10) / 10 : null;
  }
  return r.e1rm !== null && r.firstE1rm !== null ? Math.round((r.e1rm - r.firstE1rm) * 10) / 10 : null;
};

function sortRecords(list) {
  const by = {
    e1rm: (a, b) => (b.e1rm ?? -1) - (a.e1rm ?? -1) || b.maxWeight - a.maxWeight,
    name: (a, b) => a.name.localeCompare(b.name, 'es'),
    recent: (a, b) => new Date(b.lastDate) - new Date(a.lastDate),
    progress: (a, b) => (recDelta(b) ?? -Infinity) - (recDelta(a) ?? -Infinity),
  };
  return [...list].sort(by[rec.sort]);
}

function recCards() {
  const q = rec.q.trim().toLowerCase();
  const list = sortRecords(
    recInGroup().filter((r) => r.name.toLowerCase().includes(q))
  );
  if (!list.length) return '<div class="empty">Ningún ejercicio coincide con la búsqueda.</div>';
  return `<div class="rgrid">${list.map((r) => {
    const h = recHeadline(r);
    const d = recDelta(r);
    const trend = r.sessions.map((s) => s.metric).filter((v) => v !== null);
    const pr = r.prDates.length && Date.now() - new Date(r.prDates[r.prDates.length - 1]) < 14 * 86400000;
    return `<button class="rcard" data-rx="${r.exercise_id}" style="--c:${GROUP_COLORS[r.muscle_group] || '#888'}">
      <span class="rc-top">${plate(r.muscle_group)}<span class="rc-name">${esc(r.name)}</span></span>
      <span class="rc-label">${h.label}${pr ? ' <span class="badge">🏆 reciente</span>' : ''}</span>
      <span class="rc-value">${esc(h.value)}</span>
      ${r.kind === 'time' ? `<span class="rc-marks"><span>Mejor sesión <b>${fmtDur(r.bestDur)}</b></span></span>`
        : r.kind === 'cardio' ? (r.bestDist > 0 ? `<span class="rc-marks"><span>Distancia máx. <b>${fmtKg(r.bestDist)} km</b></span></span>` : '')
        : r.kind === 'assisted' ? `<span class="rc-marks"><span>Menor ayuda <b>${fmtKg(r.minAssist)} kg</b></span>${r.maxVolume > 0 ? `<span>Volumen máx. <b>${fmtInt(r.maxVolume)}</b></span>` : ''}</span>`
        : r.maxWeight > 0 ? `<span class="rc-marks"><span>Peso máx. <b>${fmtKg(r.maxWeight)} kg</b></span><span>Volumen máx. <b>${fmtInt(r.maxVolume)}</b></span></span>` : ''}
      ${spark(trend.length >= 2 ? trend : r.kind === 'assisted' ? r.sessions.map((s) => -s.assist) : r.sessions.map((s) => s.maxWeight))}
      <span class="rc-foot">${d !== null && d !== 0
        ? `<b class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲ +' : '▼ '}${fmtKg(d)} ${recUnit(r)}</b>`
        : `<span class="muted">${r.sessions.length === 1 ? 'Primera sesión' : 'Sin cambios'}</span>`}
        <span class="muted">${r.sessions.length} ses.</span></span>
    </button>`;
  }).join('')}</div>`;
}

async function viewRecords() {
  $('#view').innerHTML = `<div class="view-head"><h2>Mis récords 🏆</h2></div><p class="muted">Cargando tus mejores marcas…</p>`;
  let data;
  try {
    data = await api('/records');
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (state.tab !== 'records') return;
  rec.data = data;
  if (!data.length) {
    $('#view').innerHTML = `<div class="view-head"><h2>Mis récords 🏆</h2></div>
      <div class="empty">Todavía no tienes récords registrados.<br>¡Empieza a entrenar y aquí aparecerán tus mejores marcas!</div>`;
    return;
  }

  // Resumen y gráficas generales
  const since = Date.now() - 30 * 86400000;
  const prs30 = data.reduce((a, r) => a + r.prDates.filter((d) => new Date(d) >= since).length, 0);
  const withRm = data.filter((r) => r.e1rm !== null).sort((a, b) => b.e1rm - a.e1rm);
  const top = withRm[0];
  const topMax = withRm.length ? withRm[0].e1rm : 1;
  const hbars = withRm.slice(0, 8).map((r) => `
    <div class="hbar"><span class="hb-name">${plate(r.muscle_group)}<span>${esc(r.name)}</span></span>
      <span class="hb-track"><i style="width:${Math.max((r.e1rm / topMax) * 100, 3).toFixed(1)}%;background:${GROUP_COLORS[r.muscle_group] || CH.accent}"></i></span>
      <b>${fmt1(r.e1rm)}</b></div>`).join('');

  const months = [];
  const nowD = new Date();
  for (let i = 5; i >= 0; i--) {
    const m = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1);
    months.push({ y: m.getFullYear(), m: m.getMonth(), label: monthShort(m), name: m.toLocaleDateString('es-ES', { month: 'long' }), v: 0 });
  }
  let totalPr = 0;
  for (const r of data) for (const d of r.prDates) {
    totalPr++;
    const x = new Date(d);
    const slot = months.find((m) => m.y === x.getFullYear() && m.m === x.getMonth());
    if (slot) slot.v++;
  }
  months.forEach((m) => (m.tip = `${m.v} récord${m.v === 1 ? '' : 's'} en ${m.name}`, m.color = CH.gold));
  const prChart = months.some((m) => m.v)
    ? chartBox('Récords por mes', barChart(months, 'Récords batidos por mes'), `${prs30} récord${prs30 === 1 ? '' : 's'} en los últimos 30 días`,
        'Cada vez que superas tu mejor marca: 1RM estimado, o tiempo y duración en tiempo y cardio.')
    : `<figure class="chart"><figcaption>Récords por mes</figcaption><p class="muted chart-empty">Aún no has superado tu mejor marca en ningún ejercicio. Cuando lo hagas, lo verás aquí.</p></figure>`;

  $('#view').innerHTML = `
    <div class="view-head"><h2>Mis récords 🏆</h2><span class="muted">${data.length} ejercicios</span></div>
    <div class="filters">
      <button class="chip all" data-rg="Todos" aria-pressed="${rec.group === 'Todos'}">Todos</button>
      ${GROUPS.map((g) => `<button class="chip" data-rg="${g}" aria-pressed="${rec.group === g}">${plate(g)}${g}</button>`).join('')}
    </div>
    <div class="filters" id="rec-subs"></div>
    <div class="toolbar">
      <label class="sort"><span class="muted">Repeticiones</span>
        <select id="rec-reps">${[1, 3, 5, 8].map((n) => `<option value="${n}">${n === 1 ? 'Todas' : `${n} o más`}</option>`).join('')}</select></label>
      <label class="sort"><span class="muted">Periodo</span>
        <select id="rec-days">
          <option value="0">Siempre</option>
          <option value="30">Últimos 30 días</option>
          <option value="90">Últimos 3 meses</option>
          <option value="365">Último año</option>
        </select></label>
    </div>
    <div id="rec-max"></div>

    <details class="panel">
      <summary>Resumen y gráficas</summary>
    <div class="stats">
      <div class="stat"><b>${prs30}</b><span>récords en 30 días</span></div>
      <div class="stat"><b>${totalPr}</b><span>récords en total</span></div>
      <div class="stat wide"><b>${top ? `${fmt1(top.e1rm)} kg` : '—'}</b><span>${top ? `mejor 1RM · ${esc(top.name)}` : 'aún sin 1RM estimado'}</span></div>
    </div>

      <div class="chart-grid">
        <figure class="chart"><figcaption>Tus mayores 1RM estimados (kg)</figcaption>
          ${hbars || '<p class="muted chart-empty">Apunta series con peso para ver tus 1RM.</p>'}</figure>
        ${prChart}
      </div>

    </details>

    <details class="panel">
      <summary>Todas las marcas y 1RM</summary>
    <div class="toolbar">
      <label class="search"><span class="muted">Buscar</span>
        <input id="rec-search" type="search" placeholder="Press de banca, dominadas…" value="${esc(rec.q)}"></label>
      <label class="sort"><span class="muted">Ordenar</span>
        <select id="rec-sort">
          <option value="e1rm">Mayor 1RM</option>
          <option value="progress">Más progreso</option>
          <option value="recent">Más reciente</option>
          <option value="name">Nombre (A-Z)</option>
        </select></label>
    </div>
    <div id="rec-list">${recCards()}</div>
    <p class="chart-note foot">1RM estimado con la fórmula de Epley: peso × (1 + repeticiones ÷ 30). Solo cuentan series de hasta ${EPLEY_MAX_REPS} repeticiones. En dominadas asistidas se usa tu peso corporal menos la ayuda.</p>
    </details>`;

  $('#rec-sort').value = rec.sort;
  $('#rec-reps').value = rec.minReps;
  $('#rec-days').value = rec.days;
  const refreshMax = () => ($('#rec-max').innerHTML = recMaxHtml());
  const refresh = () => ($('#rec-list').innerHTML = recCards());
  const paintSubs = () => {
    const subs = SUBGROUPS[rec.group];
    $('#rec-subs').hidden = !subs;
    $('#rec-subs').innerHTML = subs
      ? ['', ...subs].map((o) => `<button class="chip" type="button" data-rs="${o}" aria-pressed="${rec.sub === o}">${o || 'Todo'}</button>`).join('')
      : '';
  };
  const openFrom = (e) => {
    const c = e.target.closest('[data-rx]');
    if (c) openRecordDetail(rec.data.find((r) => r.exercise_id === Number(c.dataset.rx)));
  };
  $('#rec-search').addEventListener('input', (e) => { rec.q = e.target.value; refresh(); });
  $('#rec-sort').addEventListener('change', (e) => { rec.sort = e.target.value; refresh(); });
  $('#rec-reps').addEventListener('change', (e) => { rec.minReps = Number(e.target.value); refreshMax(); });
  $('#rec-days').addEventListener('change', (e) => { rec.days = Number(e.target.value); refreshMax(); });
  document.querySelectorAll('[data-rg]').forEach((b) =>
    b.addEventListener('click', () => {
      rec.group = b.dataset.rg;
      rec.sub = '';
      document.querySelectorAll('[data-rg]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      paintSubs(); refreshMax(); refresh();
    })
  );
  $('#rec-subs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rs]');
    if (!b) return;
    rec.sub = b.dataset.rs;
    paintSubs(); refreshMax(); refresh();
  });
  $('#rec-list').addEventListener('click', openFrom);
  $('#rec-max').addEventListener('click', openFrom);
  paintSubs(); refreshMax();
}

function openRecordDetail(r) {
  if (!r) return;
  const dlg = $('#detail');
  const kind = r.kind || 'reps';
  const all = r.sessions;
  const sess = all.slice(-40);
  const multiYear = new Date(sess[0].date).getFullYear() !== new Date(sess[sess.length - 1].date).getFullYear();
  const lab = (d) => new Date(d).toLocaleDateString('es-ES', multiYear ? { day: 'numeric', month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });
  const sliced = all.length > sess.length ? `Últimas ${sess.length} sesiones de ${all.length}.` : '';
  const stat = (b, t) => `<div class="stat"><b>${b}</b><span>${t}</span></div>`;
  // Marca como récord los puntos que superan a todos los anteriores
  const runPr = (vals) => { let best = -Infinity; return vals.map((v, i) => { const pr = i > 0 && v > best; best = Math.max(best, v); return pr; }); };

  let tiles = '', body = '';

  if (kind === 'time' || kind === 'cardio') {
    const isTime = kind === 'time';
    const unitTxt = (v) => (isTime ? fmtDur(v) : `${fmtKg(v)} min`);
    const main = sess.map((s) => (isTime ? s.maxSet : s.totalReps));
    const prs = runPr(main);
    const pts = sess.map((s, i) => ({ y: main[i], label: lab(s.date), pr: prs[i],
      tip: `${lab(s.date)} · ${isTime ? 'serie más larga' : 'duración'} ${unitTxt(main[i])}${prs[i] ? ' · 🏆 récord' : ''}` }));
    const title = isTime ? 'Serie más larga por sesión (s)' : 'Duración por sesión (min)';
    body += chartBox(title, lineChart(pts, title), pts[pts.length - 1].tip, sliced);
    if (isTime) {
      body += chartBox('Tiempo total por sesión (s)',
        barChart(sess.map((s) => ({ v: s.totalReps, label: lab(s.date), tip: `${lab(s.date)} · ${fmtDur(s.totalReps)} en ${s.sets} serie${s.sets === 1 ? '' : 's'}`, color: s.totalReps === r.bestDur ? CH.gold : CH.accent })), 'Tiempo total por sesión'),
        `Mejor sesión: ${fmtDur(r.bestDur)} · ${fmtShort(r.bestDurDate)}`, sliced);
      tiles = stat(fmtDur(r.maxReps), `serie más larga · ${fmtShort(r.maxRepsDate)}`) + stat(fmtDur(r.bestDur), `mejor sesión total · ${fmtShort(r.bestDurDate)}`);
    } else {
      if (r.bestDist > 0) {
        body += chartBox('Distancia por sesión (km)',
          barChart(sess.map((s) => ({ v: s.dist, label: lab(s.date), tip: `${lab(s.date)} · ${fmtKg(s.dist)} km en ${s.totalReps} min`, color: s.dist === r.bestDist ? CH.gold : CH.accent })), 'Distancia por sesión'),
          `Mayor distancia: ${fmtKg(r.bestDist)} km · ${fmtShort(r.bestDistDate)}`, sliced);
      }
      tiles = stat(`${r.bestDur} min`, `sesión más larga · ${fmtShort(r.bestDurDate)}`) + (r.bestDist > 0 ? stat(`${fmtKg(r.bestDist)} km`, `mayor distancia · ${fmtShort(r.bestDistDate)}`) : '');
    }
  } else {
    // Fuerza (reps) y asistidas
    const assisted = kind === 'assisted';
    const hasWeight = r.maxWeight > 0;
    let evo = '';
    if (r.e1rm !== null) {
      const evoTitle = assisted ? 'Evolución del 1RM estimado con carga real (kg)' : 'Evolución del 1RM estimado (kg)';
      let best = -1;
      const pts = sess.filter((s) => s.e1rm !== null).map((s) => {
        const isPr = best >= 0 && s.e1rm > best;
        best = Math.max(best, s.e1rm);
        return { y: s.e1rm, label: lab(s.date), pr: isPr, tip: `${lab(s.date)} · 1RM est. ${fmt1(s.e1rm)} kg (${s.topSet.reps} × ${fmtKg(s.topSet.weight)} kg)${isPr ? ' · 🏆 récord' : ''}` };
      });
      const before = all.slice(0, all.length - sess.length).map((s) => s.e1rm).filter((v) => v !== null);
      if (before.length && pts.length && pts[0].pr === false && pts[0].y > Math.max(...before)) pts[0].pr = true;
      evo = chartBox(evoTitle, lineChart(pts, evoTitle), pts[pts.length - 1].tip, sliced);
    } else if (!assisted && r.maxWeight > 0) {
      const t = 'Peso máximo por sesión (kg)';
      const pts = sess.map((s) => ({ y: s.maxWeight, label: lab(s.date), tip: `${lab(s.date)} · ${fmtKg(s.maxWeight)} kg` }));
      evo = chartBox(t, lineChart(pts, t), pts[pts.length - 1].tip, sliced);
    } else if (!assisted) {
      const t = 'Repeticiones totales por sesión';
      const pts = sess.map((s) => ({ y: s.totalReps, label: lab(s.date), tip: `${lab(s.date)} · ${s.totalReps} repeticiones` }));
      evo = chartBox(t, lineChart(pts, t), pts[pts.length - 1].tip, sliced);
    }

    let assistChart = '';
    if (assisted) {
      const t = 'Ayuda por sesión (kg) · menos es mejor';
      const pts = sess.map((s) => ({ y: s.assist, label: lab(s.date), tip: `${lab(s.date)} · ${fmtKg(s.assist)} kg de ayuda` }));
      assistChart = chartBox(t, lineChart(pts, t), pts[pts.length - 1].tip, sliced);
    }

    const vol = hasWeight
      ? chartBox('Volumen por sesión (kg × reps)',
          barChart(sess.map((s) => ({ v: s.volume, label: lab(s.date), tip: `${lab(s.date)} · ${fmtInt(s.volume)} kg · ${s.sets} series`, color: s.volume === r.maxVolume ? CH.gold : CH.accent })), 'Volumen por sesión'),
          `Mejor sesión: ${fmtInt(r.maxVolume)} kg · ${fmtShort(r.maxVolumeDate)}`, sliced)
      : '';

    const wbr = r.weightByReps.filter((q) => q.weight > 0 && q.reps <= 20);
    const strength = wbr.length > 1
      ? chartBox('Tu peso máximo según las repeticiones',
          barChart(wbr.map((q) => ({ v: q.weight, label: `${q.reps}`, tip: `${q.reps} rep${q.reps === 1 ? '' : 's'}: ${fmtKg(q.weight)} kg · ${fmtShort(q.date)}` })), 'Peso máximo por número de repeticiones', { color: GROUP_COLORS[r.muscle_group] }),
          'Toca una barra', 'Eje horizontal: nº de repeticiones de la serie.')
      : '';

    const loads = r.e1rm !== null
      ? `<h4>Cargas estimadas${assisted ? ' (peso real que mueves)' : ''}</h4><div class="rms">${[1, 2, 3, 5, 8, 10].map((n) => {
          const pct = n === 1 ? 1 : 1 / (1 + n / 30);
          return `<div class="rm"><span>${n} rep${n === 1 ? '' : 's'}</span><b>${fmtKg(Math.round(r.e1rm * pct * 2) / 2)} kg</b><small>${Math.round(pct * 100)}%</small></div>`;
        }).join('')}</div>` : '';

    // Repeticiones máximas por peso. En asistidas, por nivel de ayuda (de menos a más ayuda)
    const wRows = assisted ? [...r.repsByWeight] : hasWeight ? [...r.repsByWeight].reverse() : [];
    const topReps = Math.max(1, ...wRows.map((q) => q.reps));
    const repBar = (q) => `<div class="bar-row" title="${esc(fmtShort(q.date))}">
        <span class="bar-k">${assisted ? `−${fmtKg(q.weight)} kg` : q.weight > 0 ? `${fmtKg(q.weight)} kg` : 'Sin peso'}</span>
        <span class="bar-track"><span class="bar-fill" style="width:${Math.max(4, (q.reps / topReps) * 100)}%"></span></span>
        <span class="bar-v">${q.reps}</span></div>`;
    const byWeight = wRows.length
      ? `<h4>${assisted ? 'Repeticiones máximas por ayuda' : 'Repeticiones máximas por peso'}</h4>
         <div class="bars" style="--c:${GROUP_COLORS[r.muscle_group] || '#888'}">${wRows.slice(0, 4).map(repBar).join('')}
         ${wRows.length > 4 ? `<details class="more-bars"><summary>Ver todos (${wRows.length})</summary>${wRows.slice(4).map(repBar).join('')}</details>` : ''}</div>`
      : '';

    const bwNote = assisted && r.e1rm === null
      ? `<p class="chart-note">Apunta tu peso corporal en la pestaña “Peso” para ver aquí el 1RM y el volumen con tu carga real (peso − ayuda).</p>` : '';

    tiles = [
      r.e1rm !== null ? stat(`${fmt1(r.e1rm)} kg`, `1RM est.${assisted ? ' (carga real)' : ''} · ${r.e1rmSet.reps} × ${fmtKg(r.e1rmSet.weight)} kg · ${fmtShort(r.e1rmDate)}`) : '',
      assisted ? stat(`${fmtKg(r.minAssist)} kg`, `menor ayuda · ${fmtShort(r.minAssistDate)}`) : hasWeight ? stat(`${fmtKg(r.maxWeight)} kg`, `peso máx. · ${fmtShort(r.maxWeightDate)}`) : '',
      hasWeight ? stat(fmtInt(r.maxVolume), `mejor volumen · ${fmtShort(r.maxVolumeDate)}`) : '',
      stat(r.maxReps, `máx. reps en una serie · ${fmtShort(r.maxRepsDate)}`),
    ].join('');
    body = `${bwNote}${evo}${assistChart}${vol}${strength}${loads}${byWeight}`;
  }

  dlg.innerHTML = `
    <div class="dlg-head">${plate(r.muscle_group)}<h3>${esc(r.name)}</h3>
      <button class="x" id="det-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      <div class="stats">${tiles}</div>
      ${body}
    </div>`;
  $('#det-close', dlg).onclick = () => dlg.close();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  dlg.showModal();
  dlg.querySelector('.dlg-body').scrollTop = 0;
}

// ---------- Vista: Historial ----------
const hist = { q: '', group: 'Todos', sub: '', adv: store.get('histAdv', '0') === '1', pr: false, items: [], hasMore: false, loading: false, seq: 0 };
let histTimer;

function histStats(logs, prDates) {
  const days = new Map();
  for (const l of logs) {
    const k = dayKey(l.t);
    const d = days.get(k) || { v: 0, s: 0, n: 0, date: startOfDay(l.t) };
    d.v += l.v; d.s += l.s; d.n += 1;
    days.set(k, d);
  }
  const today = startOfDay(new Date());
  const thisWeek = weekStart(today);
  const sumRange = (from, to) => {
    let v = 0, n = 0;
    for (const d of days.values()) if (d.date >= from && d.date < to) { v += d.v; n++; }
    return { v, n };
  };
  const wk = sumRange(thisWeek, addDays(thisWeek, 7));
  const prevWk = sumRange(addDays(thisWeek, -7), thisWeek);
  // Racha: semanas seguidas con al menos un entreno (si esta semana aún no has entrenado, empieza en la anterior)
  let cursor = wk.n ? thisWeek : addDays(thisWeek, -7);
  let streak = 0;
  while (sumRange(cursor, addDays(cursor, 7)).n) { streak++; cursor = addDays(cursor, -7); }
  const v7 = sumRange(addDays(today, -6), addDays(today, 1)).v;
  const vPrev7 = sumRange(addDays(today, -13), addDays(today, -6)).v;
  const prs30 = prDates ? prDates.filter((d) => new Date(d) >= addDays(today, -30)).length : null;

  const weeks = [];
  for (let i = 11; i >= 0; i--) {
    const ws = addDays(thisWeek, -7 * i);
    const s = sumRange(ws, addDays(ws, 7));
    weeks.push({ v: s.v, label: `${ws.getDate()}/${ws.getMonth() + 1}`, color: i === 0 ? CH.ink : CH.accent,
      tip: `Semana del ${ws.toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })} · ${fmtInt(s.v)} kg · ${s.n} día${s.n === 1 ? '' : 's'}` });
  }
  const dow = DOW.map((l, i) => ({ v: 0, label: l, tip: '' }));
  const limit = addDays(thisWeek, -77);
  for (const d of days.values()) if (d.date >= limit) dow[(d.date.getDay() + 6) % 7].v++;
  dow.forEach((d, i) => (d.tip = `${d.v} entreno${d.v === 1 ? '' : 's'} en ${['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'][i]} (12 semanas)`, d.color = CH.accent));

  const since = addDays(today, -29);
  const bySets = {};
  for (const l of logs) if (new Date(l.t) >= since && l.k !== 'cardio') bySets[l.g] = (bySets[l.g] || 0) + l.s; // el cardio no cuenta como series
  const parts = GROUPS.filter((g) => bySets[g]).map((g) => ({ label: g, value: bySets[g], color: GROUP_COLORS[g], tip: '' }));
  const totalSets = parts.reduce((a, p) => a + p.value, 0);
  parts.forEach((p) => (p.tip = `${p.label}: ${p.value} series (${Math.round((p.value / totalSets) * 100)}%)`));

  // Series efectivas por grupo en los últimos 7 días (sin cardio; el servidor ya excluye calentamientos)
  const since7 = addDays(today, -6);
  const by7 = {};
  const sub7 = {}; // series por subgrupo dentro de cada grupo ('' = ejercicios sin subgrupo)
  for (const l of logs) {
    if (new Date(l.t) < since7 || l.k === 'cardio') continue;
    by7[l.g] = (by7[l.g] || 0) + l.s;
    if (SUBGROUPS[l.g]) {
      const o = (sub7[l.g] = sub7[l.g] || {});
      o[l.sg || ''] = (o[l.sg || ''] || 0) + l.s;
    }
  }
  // RIR medio de los últimos 30 días (solo las series en las que lo anotaste)
  let rirSum = 0, rirN = 0;
  for (const l of logs) if (new Date(l.t) >= since && l.rn) { rirSum += l.rs; rirN += l.rn; }
  const rir = rirN ? rirSum / rirN : null;

  return { days, wk, prevWk, streak, v7, vPrev7, prs30, weeks, dow, parts, totalSets, by7, sub7, rir };
}

// Series por músculo: zona orientativa de 10-20 series semanales por grupo (Schoenfeld 2017)
const SET_LO = 10, SET_HI = 20;
function muscleWeek(st) {
  const gs = GROUPS.filter((g) => g !== 'Cardio');
  const max = Math.max(SET_HI + 4, ...gs.map((g) => st.by7[g] || 0));
  const total = gs.reduce((a, g) => a + (st.by7[g] || 0), 0);
  const subRow = (g, name, n) => {
    const none = n === 0;
    const tip = name === 'Sin clasificar'
      ? `${n} series de ${g} sin subgrupo: asígnalo en el ejercicio para contarlas aquí`
      : `${name}: ${n} serie${n === 1 ? '' : 's'} en 7 días${none ? ' · sin trabajar esta semana' : ''}`;
    return `<div class="sbar sub${none ? ' zero' : ''}" data-tip="${esc(tip)}" tabindex="0" style="--c:${GROUP_COLORS[g]}">
      <span class="sb-name"><span>${name}</span></span>
      <span class="sb-track"><i class="sb-fill" style="width:${n ? Math.max((n / max) * 100, 2).toFixed(1) : 0}%"></i></span>
      <b>${n}</b></div>`;
  };
  const bars = gs.map((g) => {
    const n = st.by7[g] || 0;
    const zone = n < SET_LO ? 'low' : n <= SET_HI ? 'ok' : 'high';
    const target = state.prefs.muscles[g];
    const msg = target ? (n < target ? `te faltan ${target - n} para tu objetivo de ${target}` : `objetivo de ${target} completado`) : n < SET_LO ? `te faltan ${SET_LO - n} para llegar a ${SET_LO}` : n <= SET_HI ? 'zona recomendada' : 'volumen alto';
    let html = `<div class="sbar ${zone}" data-tip="${esc(`${g}: ${n} series en 7 días · ${msg}`)}" tabindex="0">
      <span class="sb-name">${plate(g)}<span>${g}</span></span>
      <span class="sb-track"><i class="sb-zone" style="left:${((SET_LO / max) * 100).toFixed(1)}%;width:${(((SET_HI - SET_LO) / max) * 100).toFixed(1)}%"></i><i class="sb-fill" style="width:${n ? Math.max((n / max) * 100, 2).toFixed(1) : 0}%"></i></span>
      <b>${target ? `${n}/${target}` : n}</b></div>`;
    if (SUBGROUPS[g] && n > 0) {
      const sub = st.sub7[g] || {};
      html += SUBGROUPS[g].map((name) => subRow(g, name, sub[name] || 0)).join('');
      if (sub['']) html += subRow(g, 'Sin clasificar', sub['']);
    }
    return html;
  }).join('');
  return chartBox('Series por músculo (7 días)', `<div class="sbars">${bars}</div>`, `${total} series efectivas en los últimos 7 días`,
    'Banda verde = 10-20 series semanales por grupo (Schoenfeld 2017). Ámbar = por debajo; azul = por encima. Las filas de debajo reparten las series entre los subgrupos: sirven para ver descompensaciones (por ejemplo, cuádriceps sin femoral). Cada ejercicio solo suma a su músculo principal; no cuentan calentamientos ni cardio.');
}

function histCharts(st) {
  const hm = heatmap(st.days);
  const delta = st.vPrev7 ? Math.round(((st.v7 - st.vPrev7) / st.vPrev7) * 100) : null;
  const tiles = `<div class="stats">
    <div class="stat"><b>${st.wk.n}</b><span>${st.wk.n === 1 ? 'día' : 'días'} esta semana${st.prevWk.n ? ` · ${st.prevWk.n} la anterior` : ''}</span></div>
    <div class="stat"><b>${st.streak}</b><span>${st.streak === 1 ? 'semana' : 'semanas'} seguidas</span></div>
    <div class="stat"><b>${fmtInt(st.v7)}</b><span>kg en 7 días${delta !== null ? ` · <em class="${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲ +' : '▼ '}${delta}%</em>` : ''}</span></div>
    <div class="stat"><b>${st.prs30 === null ? '…' : st.prs30}</b><span>🏆 récords en 30 días</span></div>
    <div class="stat"><b>${st.rir === null ? '—' : fmtRir(st.rir)}</b><span>RIR medio · 30 días${st.rir === null ? ' (aún sin anotar)' : st.rir < 1 ? ' · casi al fallo' : st.rir <= 3 ? ' · cerca del fallo' : ' · mucho margen'}</span></div>
  </div>`;
  const donutBlock = st.parts.length
    ? chartBox('Series por grupo (30 días)', `<div class="donut-wrap">${donut(st.parts, String(st.totalSets), 'series', 'Reparto de series por grupo muscular')}
        <ul class="legend">${st.parts.map((p) => `<li><i style="background:${p.color}"></i>${p.label}<b>${Math.round((p.value / st.totalSets) * 100)}%</b></li>`).join('')}</ul></div>`,
        'Toca un trozo del anillo')
    : `<figure class="chart"><figcaption>Series por grupo (30 días)</figcaption><p class="muted chart-empty">No hay series en los últimos 30 días.</p></figure>`;
  return `${tiles}
    <details class="panel" open>
      <summary>Constancia</summary>
      <div class="chart-grid">
        ${chartBox(`Calendario de entrenos`, hm.svg, `${hm.trained} día${hm.trained === 1 ? '' : 's'} entrenado${hm.trained === 1 ? '' : 's'} en 20 semanas`, 'Más oscuro = más volumen ese día.').replace('<figure class="chart">', '<figure class="chart wide">')}
        ${chartBox('¿Qué días entrenas?', barChart(st.dow, 'Entrenos por día de la semana'), 'Toca una barra')}
      </div>
    </details>
    <details class="panel" open>
      <summary>Carga y músculos</summary>
      <div class="chart-grid">
        ${chartBox('Volumen semanal (kg)', barChart(st.weeks, 'Volumen total por semana'), `Esta semana: ${fmtInt(st.weeks[11].v)} kg`, 'Últimas 12 semanas; la oscura es la actual.')}
        ${muscleWeek(st)}
        ${donutBlock}
      </div>
    </details>`;
}

// Básico: ejercicio, series y kilos. Avanzado (adv): récord, 1RM, RIR y serie principal destacada.
function histItem(l, adv, actions = true) {
  const kind = l.kind || 'reps';
  const sets = l.sets;
  let chips, right = '';
  if (kind === 'reps' || kind === 'assisted') {
    let bestIdx = -1, bestV = -1;
    if (adv && kind === 'reps') sets.forEach((x, i) => { if (x.warmup) return; const e = epley(x.weight, x.reps); if (e !== null && e > bestV) { bestV = e; bestIdx = i; } });
    chips = sets.map((x, i) => {
      const w = x.warmup ? 'C · ' : '';
      const rir = adv && hasRir(x) ? `<small> RIR ${x.rir}</small>` : '';
      return kind === 'assisted'
        ? `<span class="sc${x.warmup ? ' warm' : ''}">${w}${x.reps}<small> reps</small> · −${fmtKg(x.weight)}<small>kg</small>${rir}</span>`
        : `<span class="sc${i === bestIdx ? ' best' : ''}${x.warmup ? ' warm' : ''}">${w}${x.weight > 0 ? `${fmtKg(x.weight)}<small>kg</small> × ${x.reps}` : `${x.reps}<small> reps</small>`}${rir}</span>`;
    }).join('');
    if (adv) {
      right = l.e1rm !== null ? `<b>${fmt1(l.e1rm)}</b><span>1RM est.</span>`
        : kind === 'assisted' ? `<b>${fmtKg(Math.min(...sets.map((x) => x.weight)))}</b><span>kg ayuda</span>`
        : `<b>${fmtInt(l.volume)}</b><span>kg·reps</span>`;
    }
  } else {
    chips = sets.map((x) => `<span class="sc">${esc(fmtSets([x], kind))}</span>`).join('');
    if (adv) {
      const tot = sets.reduce((a, x) => a + x.reps, 0);
      const dist = Math.round(sets.reduce((a, x) => a + x.weight, 0) * 100) / 100;
      right = kind === 'time' ? `<b>${tot}</b><span>seg</span>` : `<b>${tot}</b><span>min${dist ? ` · ${fmtKg(dist)} km` : ''}</span>`;
    }
  }
  return `<li class="drow" style="--c:${GROUP_COLORS[l.muscle_group] || '#888'}">
    ${plate(l.muscle_group)}
    <div class="dmain">
      <div class="dname">${esc(l.name)}${adv && l.is_pr ? ' <span class="badge pr">🏆 Récord</span>' : ''}</div>
      <div class="dsets">${chips}</div>
    </div>
    ${right ? `<div class="d1rm">${right}</div>` : ''}
    ${actions ? `<button class="x" data-edit-log="${l.id}" aria-label="Editar registro">✎</button>
    <button class="x" data-del-log="${l.id}" aria-label="Borrar registro">✕</button>` : ''}
  </li>`;
}

// Corregir las series de un registro ya guardado
function openEditLog(l) {
  if (!l) return;
  const kind = l.kind || 'reps';
  const dlg = $('#logger');
  const rows = l.sets.map((x) => ({ reps: x.reps, weight: x.weight, rir: x.rir ?? '', done: false, warmup: !!x.warmup }));
  dlg.innerHTML = `
    <div class="dlg-head">${plate(l.muscle_group)}<h3>${esc(l.name)}</h3>
      <button class="x" id="dlg-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      <div class="last">Editando el registro del ${esc(fmtDay(l.performed_at))}</div>
      <div id="dlg-editor"></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" id="dlg-cancel" type="button">Cancelar</button>
      <button class="btn btn-primary" id="dlg-save" type="button">Guardar cambios</button>
    </div>`;
  mountSetEditor($('#dlg-editor', dlg), rows, kind);
  $('#dlg-close', dlg).onclick = $('#dlg-cancel', dlg).onclick = () => dlg.close();
  $('#dlg-save', dlg).onclick = async () => {
    const btn = $('#dlg-save', dlg);
    btn.disabled = true;
    try {
      await api(`/logs/${l.id}`, { method: 'PUT', body: { sets: rows } });
      dlg.close();
      toast('Registro actualizado');
      viewHistory();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };
  dlg.showModal();
}

// Abre el editor de rutinas relleno con lo entrenado ese día.
// Vuelve a pedir el historial sin filtros para no dejarse ejercicios fuera.
async function routineFromDay(day) {
  const logs = [];
  for (let offset = 0; ; offset += 100) {
    const r = await api(`/history?limit=100&offset=${offset}`);
    logs.push(...r.items.filter((l) => dayKey(l.performed_at) === day));
    const last = r.items[r.items.length - 1];
    if (!r.hasMore || !last || (logs.length && dayKey(last.performed_at) !== day)) break;
  }
  if (!logs.length) return;
  if (state.builder && state.builder.items.length && !confirm('Tienes una rutina a medio editar. ¿Descartarla?')) return;
  const byEx = new Map();
  logs.reverse().forEach((l) => {
    if (!byEx.has(l.exercise_id)) byEx.set(l.exercise_id, { ...l, sets: [] });
    byEx.get(l.exercise_id).sets.push(...l.sets);
  });
  const items = [...byEx.values()].map((l) => {
    const work = l.sets.filter((x) => !x.warmup);
    const sets = work.length ? work : l.sets;
    const n = sets.map((x) => x.reps);
    const [a, b] = [Math.min(...n), Math.max(...n)];
    const unit = l.kind === 'time' ? ' s' : l.kind === 'cardio' ? ' min' : '';
    return { exercise_id: l.exercise_id, name: l.name, muscle_group: l.muscle_group, sets: sets.length, reps: (a === b ? String(a) : `${a}-${b}`) + unit };
  });
  state.builder = { id: null, name: `Entreno del ${new Date(logs[0].performed_at).toLocaleDateString('es', { day: 'numeric', month: 'long' })}`, q: '', items };
  goto('routines');
}

function histList() {
  const adv = hist.adv;
  if (!hist.items.length) {
    return hist.loading ? '<p class="muted">Cargando…</p>'
      : `<div class="empty">${hist.q || hist.group !== 'Todos' || hist.pr ? 'No hay registros con ese filtro.' : 'Aquí verás todo lo que entrenes.<br>Empieza apuntando series en Entrenar.'}</div>`;
  }
  const byDay = new Map();
  for (const l of hist.items) {
    const k = dayKey(l.performed_at);
    if (!byDay.has(k)) byDay.set(k, { date: l.performed_at, items: [] });
    byDay.get(k).items.push(l);
  }
  const work = (l) => l.sets.filter((x) => !x.warmup).length; // los calentamientos no cuentan como series
  return [...byDay.values()].map((d) => {
    const sets = d.items.reduce((a, l) => a + work(l), 0);
    const vol = d.items.reduce((a, l) => a + l.volume, 0);
    const prs = d.items.filter((l) => l.is_pr).length;
    const bySet = {};
    d.items.forEach((l) => (bySet[l.muscle_group] = (bySet[l.muscle_group] || 0) + work(l)));
    const bar = GROUPS.filter((g) => bySet[g]).map((g) => `<i style="flex:${bySet[g]};background:${GROUP_COLORS[g]}" title="${g}: ${bySet[g]} series"></i>`).join('');
    return `<section class="dcard">
      <header class="dhead">
        <div><h3 class="dtitle">${esc(fmtDay(d.date))}</h3>
          <div class="dsub">${d.items.length} ejercicio${d.items.length === 1 ? '' : 's'} · ${sets} series${vol ? ` · ${fmtInt(vol)} kg` : ''}${adv && prs ? ` · 🏆 ${prs}` : ''}</div></div>
        ${adv ? `<div class="dbar" aria-hidden="true">${bar}</div>` : ''}
      </header>
      <ul class="dlist">${d.items.map((x) => histItem(x, adv)).join('')}</ul>
      <div class="actions" style="padding:10px"><button class="btn btn-small" data-to-routine="${dayKey(d.date)}" type="button">Guardar como rutina</button></div>
    </section>`;
  }).join('');
}

function histPaint() {
  $('#h-list').innerHTML = histList();
  $('#h-more').hidden = !hist.hasMore;
  $('#h-more').disabled = hist.loading;
}

async function histLoad(reset) {
  const my = ++hist.seq;
  if (reset) { hist.items = []; hist.hasMore = false; }
  hist.loading = true;
  histPaint();
  const qs = new URLSearchParams({ limit: '40', offset: String(hist.items.length) });
  if (hist.q.trim()) qs.set('q', hist.q.trim());
  if (hist.group !== 'Todos') qs.set('group', hist.group);
  if (hist.sub) qs.set('sub', hist.sub);
  if (hist.pr) qs.set('pr', '1');
  try {
    const r = await api(`/history?${qs}`);
    if (my !== hist.seq || state.tab !== 'history') return;
    hist.items = hist.items.concat(r.items);
    hist.hasMore = r.hasMore;
  } catch (err) {
    if (my === hist.seq) toast(err.message, true);
  }
  if (my !== hist.seq || state.tab !== 'history') return;
  hist.loading = false;
  histPaint();
}

// ---------- Vista: Historial ----------
// Arriba el buscador y los filtros; debajo, tus días de más reciente a más antiguo.
// El interruptor "Datos avanzados" añade récords, 1RM, RIR y la barra de músculos del día.
async function viewHistory() {
  hist.q = ''; hist.group = 'Todos'; hist.sub = ''; hist.pr = false;
  $('#view').innerHTML = `
    <div class="view-head"><h2>Historial</h2>
      <label class="switch"><input type="checkbox" id="h-adv"${hist.adv ? ' checked' : ''}><span>Datos avanzados</span></label></div>
    <label class="search"><span class="muted">Buscar ejercicio</span>
      <input id="h-search" type="search" placeholder="Press de banca, remo…"></label>
    <div class="filters">
      <button class="chip all" data-hg="Todos" aria-pressed="true">Todos</button>
      ${GROUPS.map((g) => `<button class="chip" data-hg="${g}" aria-pressed="false">${plate(g)}${g}</button>`).join('')}
      <button class="chip all" data-hpr aria-pressed="false"${hist.adv ? '' : ' hidden'}>🏆 Solo récords</button>
    </div>
    <div class="filters" id="h-subs" hidden></div>
    <div id="h-list"></div>
    <div class="more"><button class="btn" id="h-more" hidden>Ver registros anteriores</button></div>`;

  const paintSubs = () => {
    const box = $('#h-subs');
    const opts = SUBGROUPS[hist.group];
    box.hidden = !opts;
    box.innerHTML = opts
      ? [['', `Todo ${hist.group.toLowerCase()}`], ...opts.map((o) => [o, o])]
          .map(([v, l]) => `<button class="chip-s" data-hs="${esc(v)}" aria-pressed="${hist.sub === v}" type="button">${esc(l)}</button>`).join('')
      : '';
  };

  $('#h-adv').addEventListener('change', (e) => {
    hist.adv = e.target.checked;
    store.set('histAdv', hist.adv ? '1' : '0');
    $('[data-hpr]').hidden = !hist.adv;
    if (!hist.adv && hist.pr) {
      hist.pr = false;
      $('[data-hpr]').setAttribute('aria-pressed', 'false');
      histLoad(true);
    } else {
      histPaint();
    }
  });
  $('#h-search').addEventListener('input', (e) => {
    hist.q = e.target.value;
    clearTimeout(histTimer);
    histTimer = setTimeout(() => histLoad(true), 280);
  });
  document.querySelectorAll('[data-hg]').forEach((b) =>
    b.addEventListener('click', () => {
      hist.group = b.dataset.hg;
      hist.sub = '';
      document.querySelectorAll('[data-hg]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      paintSubs();
      histLoad(true);
    })
  );
  $('#h-subs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-hs]');
    if (!b) return;
    hist.sub = b.dataset.hs;
    paintSubs();
    histLoad(true);
  });
  $('[data-hpr]').addEventListener('click', (e) => {
    hist.pr = !hist.pr;
    e.currentTarget.setAttribute('aria-pressed', String(hist.pr));
    histLoad(true);
  });
  $('#h-more').addEventListener('click', () => histLoad(false));
  $('#h-list').addEventListener('click', async (e) => {
    const save = e.target.closest('[data-to-routine]');
    if (save) {
      save.disabled = true;
      try { await routineFromDay(save.dataset.toRoutine); } catch (err) { toast(err.message, true); }
      save.disabled = false;
      return;
    }
    const ed = e.target.closest('[data-edit-log]');
    if (ed) {
      openEditLog(hist.items.find((x) => x.id === Number(ed.dataset.editLog)));
      return;
    }
    const btn = e.target.closest('[data-del-log]');
    if (!btn) return;
    if (!confirm('¿Borrar este registro?')) return;
    try {
      await api(`/logs/${btn.dataset.delLog}`, { method: 'DELETE' });
      toast('Registro borrado');
      viewHistory();
    } catch (err) {
      toast(err.message, true);
    }
  });
  histLoad(true);
}

// ---------- Vista: Progreso → Resumen (gráficas y tarjetas) ----------
async function viewProgress() {
  $('#view').innerHTML = `<div class="view-head"><h2>Resumen</h2></div><p class="muted">Cargando…</p>`;
  let stats, recs = null;
  try {
    [stats, recs] = await Promise.all([api('/stats'), api('/records').catch(() => null)]);
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (state.tab !== 'summary') return;
  const prDates = recs ? recs.flatMap((r) => r.prDates) : null;
  const st = histStats(stats.logs, prDates);
  $('#view').innerHTML = `
    <div class="view-head"><h2>Resumen</h2><span class="muted">Tu constancia, tu carga y tus músculos</span></div>
    ${stats.logs.length ? histCharts(st) : '<div class="empty">Cuando apuntes entrenos verás aquí tus gráficas.</div>'}`;
}

// ---------- Vista: Hoy ----------
async function viewToday() {
  const head = `<div class="view-head"><h2>Hoy</h2><span class="muted">${esc(fmtDate(new Date().toISOString()))}</span></div>`;
  $('#view').innerHTML = head + '<p class="muted">Cargando…</p>';
  let h, stats;
  try {
    [h, stats] = await Promise.all([api('/history?limit=40'), api('/stats')]);
  } catch (err) {
    $('#view').innerHTML = head + `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (state.tab !== 'today') return;

  const items = h.items;
  const routines = [...state.routines].sort((a, b) => a.id - b.id); // orden de creación = orden de rotación
  const trainedToday = items.length > 0 && dayKey(items[0].performed_at) === dayKey(new Date());

  // Entreno guiado a medias
  const s = state.session;
  const live = s && !s.finished
    ? `<article class="card live"><div class="card-head"><div><h3>Entreno en curso</h3>
        <span class="muted">${esc(s.routine.name)} · ejercicio ${s.i + 1} de ${s.routine.exercises.length}</span></div>
        <button class="btn btn-primary btn-small" data-go="routines" type="button">Continuar</button></div></article>`
    : '';

  // Rutina que toca: la siguiente a la última que hiciste
  let next = '';
  if (routines.length) {
    const lastR = items.find((l) => l.routine_id && routines.some((r) => r.id === l.routine_id));
    const idx = lastR ? routines.findIndex((r) => r.id === lastR.routine_id) : -1;
    const n = routines[(idx + 1) % routines.length];
    const others = routines.filter((r) => r.id !== n.id);
    next = `<article class="card">
      <div class="card-head"><div><h3>${trainedToday ? 'Siguiente en tu rotación' : 'Te toca'}: ${esc(n.name)}</h3>
        ${trainedToday ? '<span class="muted">✅ Hoy ya has entrenado</span>' : ''}</div>
        <button class="btn btn-primary btn-small" data-today-train="${n.id}" type="button">Empezar</button></div>
      <ul class="list">${n.exercises.map((e) => `<li><div class="row">${plate(e.muscle_group)}<span class="name">${esc(e.name)}</span>
        <span class="target">${e.target_sets} × ${esc(e.target_reps)}</span></div></li>`).join('')}</ul>
      ${others.length ? `<div class="today-others"><span class="muted">Otra rutina:</span>${others.map((r) => `<button class="chip-s" data-today-train="${r.id}" type="button">${esc(r.name)}</button>`).join('')}</div>` : ''}
    </article>`;
  } else {
    next = `<div class="empty">Todavía no tienes rutinas.<br>
      <button class="link" data-go="routines" type="button">Crea una</button> o copia una de las <button class="link" data-go="suggested" type="button">sugeridas</button>.</div>`;
  }

  // Última sesión
  let last = '';
  if (items.length) {
    const k = dayKey(items[0].performed_at);
    const day = items.filter((l) => dayKey(l.performed_at) === k);
    const sets = day.reduce((a, l) => a + l.sets.filter((x) => !x.warmup).length, 0);
    const vol = day.reduce((a, l) => a + l.volume, 0);
    last = `<h3 class="today-h">Última sesión</h3>
      <section class="dcard"><header class="dhead today-dh"><div><h3 class="dtitle">${esc(fmtDay(items[0].performed_at))}</h3>
        <div class="dsub">${day.length} ejercicio${day.length === 1 ? '' : 's'} · ${sets} series${vol ? ` · ${fmtInt(vol)} kg` : ''}</div></div>
        <button class="link" data-go="history" type="button">Ver historial</button></header>
        <ul class="dlist">${day.map((l) => histItem(l, false, false)).join('')}</ul></section>`;
  }

  // La semana
  const st = histStats(stats.logs, null);
  const week = stats.logs.length
    ? `<h3 class="today-h">Esta semana</h3><div class="stats">
        <div class="stat"><b>${st.wk.n}</b><span>${st.wk.n === 1 ? 'día' : 'días'} entrenado${st.wk.n === 1 ? '' : 's'}</span></div>
        <div class="stat"><b>${st.streak}</b><span>${st.streak === 1 ? 'semana' : 'semanas'} seguidas</span></div>
        <div class="stat"><b>${fmtInt(st.v7)}</b><span>kg en 7 días</span></div></div>
      <button class="link" data-go="summary" type="button">Ver progreso</button>`
    : '';

  $('#view').innerHTML = head + live + next + last + week + weekTargetsHtml(st.by7);
  $('#w-edit').addEventListener('click', openTargets);
  document.querySelectorAll('[data-today-train]').forEach((b) =>
    b.addEventListener('click', () => startSession(state.routines.find((r) => r.id === Number(b.dataset.todayTrain))))
  );
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => goto(b.dataset.go)));
}

// ---------- Objetivo de series semanales ----------
function weekTargetsHtml(by7) {
  const list = GROUPS.filter((g) => state.prefs.muscles[g]);
  return `<h3 class="today-h">Series por músculo (7 días)</h3>
    ${list.length ? `<section class="mx">${list.map((g) => {
      const n = by7[g] || 0, t = state.prefs.muscles[g];
      return `<div class="goal"><div><span>${plate(g)}${g}</span><b>${n} de ${t}</b></div>
        <progress max="${t}" value="${Math.min(n, t)}" aria-label="Series de ${g}"></progress>
        <small>${n >= t ? '✅ Completado' : `Te faltan ${t - n}`}</small></div>`;
    }).join('')}</section>` : ''}
    <button class="link" id="w-edit" type="button">${list.length ? 'Cambiar objetivos' : 'Poner objetivos semanales'}</button>`;
}

function openTargets() {
  const dlg = $('#logger');
  dlg.innerHTML = `<div class="dlg-head"><h3>Series por semana</h3></div>
    <div class="dlg-body"><p class="muted">Deja en blanco los grupos sin objetivo. Como referencia, 10-20 series.</p>
      ${GROUPS.filter((g) => g !== 'Cardio').map((g) => `<label class="target-row"><span>${plate(g)}${g}</span>
        <input type="number" min="0" max="60" inputmode="numeric" data-g="${g}" value="${state.prefs.muscles[g] || ''}"></label>`).join('')}</div>
    <div class="dlg-foot"><button class="btn" id="t-cancel" type="button">Cancelar</button>
      <button class="btn btn-primary" id="t-save" type="button">Guardar</button></div>`;
  $('#t-cancel', dlg).onclick = () => dlg.close();
  $('#t-save', dlg).onclick = async () => {
    const targets = Object.fromEntries([...dlg.querySelectorAll('[data-g]')].map((i) => [i.dataset.g, i.value]));
    try {
      state.prefs.muscles = await api('/muscle-targets', { method: 'PUT', body: { targets } });
      dlg.close();
      render();
    } catch (err) {
      toast(err.message, true);
    }
  };
  dlg.showModal();
}

// ---------- Vista: Peso corporal ----------
// Se apunta cuando quieras: la app nunca te lo pide ni te avisa. Un valor por día (si repites día, se actualiza).
const BW_RANGES = [['30', '30 días'], ['90', '3 meses'], ['180', '6 meses'], ['365', '1 año'], ['all', 'Todo']];
const bwDay = (d) => fmtShort(d + 'T12:00:00');

async function viewBody() {
  $('#view').innerHTML = '<div class="view-head"><h2>Peso corporal</h2></div><p class="muted">Cargando…</p>';
  let data;
  try {
    data = await api('/bodyweight');
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (state.tab !== 'body') return;

  const range = store.get('bwRange', '90');
  const DAY = 86400000;
  const all = data.map((d) => ({ ...d, t: Date.parse(d.date + 'T00:00:00Z') }));
  // Tendencia = media de las pesadas de los últimos 7 días (el peso varía 0,5-2 kg al día por agua, comida y sal)
  all.forEach((d) => {
    const win = all.filter((x) => x.t <= d.t && x.t > d.t - 7 * DAY);
    d.avg = win.reduce((a, x) => a + x.kg, 0) / win.length;
  });
  const cutoff = range === 'all' ? -Infinity : Date.now() - Number(range) * DAY;
  const shown = all.filter((d) => d.t >= cutoff);
  const pts = shown.map((d) => ({
    x: d.t, y: d.avg, r: d.kg, label: bwDay(d.date),
    tip: `${bwDay(d.date)} · ${fmt1(d.kg)} kg · media 7 días ${fmt1(d.avg)} kg`,
  }));

  const last = all[all.length - 1];
  const change = shown.length >= 2 ? shown[shown.length - 1].avg - shown[0].avg : null;
  const sign = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt1(Math.abs(n))}`;

  const row = (d) => `<li><div class="row"><span class="name">${esc(bwDay(d.date))}</span>
      <span class="meta">${fmt1(d.kg)} kg</span>
      <button class="x" data-bw-del="${d.id}" type="button" aria-label="Borrar peso del ${esc(bwDay(d.date))}">✕</button></div></li>`;
  const recent = [...all].reverse();

  $('#view').innerHTML = `
    <div class="view-head"><h2>Peso corporal</h2><span class="muted">Apúntalo cuando quieras</span></div>
    <form class="add-ex" id="bw-form">
      <label>Peso (kg)<input name="kg" inputmode="decimal" required placeholder="72,5" autocomplete="off"></label>
      <label>Fecha<input name="date" type="date" value="${dayKey(new Date())}" max="${dayKey(new Date())}" required></label>
      <button class="btn btn-primary" type="submit">Guardar</button>
    </form>
    ${all.length ? `
      <div class="stats" style="margin-top:18px">
        <div class="stat"><b>${fmt1(last.kg)} kg</b><span>último · ${esc(bwDay(last.date))}</span></div>
        <div class="stat"><b>${change === null ? '—' : sign(change)}</b><span>${change === null ? 'cambio (necesito 2 pesadas)' : 'kg de cambio en el periodo'}</span></div>
        <div class="stat"><b>${all.length}</b><span>registros</span></div>
      </div>
      <div class="range-row" role="group" aria-label="Periodo">
        ${BW_RANGES.map(([k, l]) => `<button class="chip-s" data-bwr="${k}" aria-pressed="${k === range}" type="button">${l}</button>`).join('')}
      </div>
      ${pts.length
        ? chartBox('Tendencia (media de 7 días)', lineChart(pts, 'Peso corporal', { dots: false }), pts[pts.length - 1].tip,
            'La línea es la tendencia; los puntos pequeños son cada pesada. Mide siempre en condiciones parecidas (por ejemplo, por la mañana).')
        : '<div class="empty">No hay pesadas en este periodo.</div>'}
      <ul class="list">${recent.slice(0, 10).map(row).join('')}</ul>
      ${recent.length > 10 ? `<details class="bw-more"><summary>Ver todos (${recent.length})</summary><ul class="list">${recent.slice(10).map(row).join('')}</ul></details>` : ''}
      <p class="chart-note foot">Para corregir un peso, guarda otro valor en la misma fecha. También se usa para calcular tu carga real en dominadas asistidas (peso corporal − ayuda).</p>`
    : '<div class="empty">Apunta tu primer peso para ver la gráfica.<br>Solo lo registras tú, cuando quieras: la app no te lo pedirá.</div>'}`;

  $('#bw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const kg = parseFloat(f.elements.kg.value.replace(',', '.'));
    if (!(kg >= 20 && kg <= 400)) return toast('Escribe un peso entre 20 y 400 kg', true);
    try {
      await api('/bodyweight', { method: 'POST', body: { kg, date: f.elements.date.value } });
      toast('Peso guardado');
      viewBody();
    } catch (err) {
      toast(err.message, true);
    }
  });
  document.querySelectorAll('[data-bwr]').forEach((b) =>
    b.addEventListener('click', () => {
      store.set('bwRange', b.dataset.bwr);
      viewBody();
    })
  );
  document.querySelectorAll('[data-bw-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('¿Borrar este peso?')) return;
      try {
        await api(`/bodyweight/${b.dataset.bwDel}`, { method: 'DELETE' });
        viewBody();
      } catch (err) {
        toast(err.message, true);
      }
    })
  );
}

// ---------- Inicio ----------
(async function boot() {
  // Permite instalar la app en el móvil y abrirla a pantalla completa
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
  try {
    const me = await api('/me');
    await startApp(me.username);
  } catch (err) {
    showAuth();
    if (err.offline) $('#auth-error').textContent = err.message;
  }
})();
