const $ = (s, r = document) => r.querySelector(s);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const GROUPS = ['Pecho', 'Espalda', 'Hombro', 'Bíceps', 'Tríceps', 'Piernas', 'Core'];
// Colores inspirados en los discos de competición
const GROUP_COLORS = {
  Pecho: '#c8312b',
  Espalda: '#1f5fbf',
  Hombro: '#2e8b57',
  'Bíceps': '#e0701f',
  'Tríceps': '#7a4fb5',
  Piernas: '#e6b422',
  Core: '#5b6b75',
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
  tab: 'exercises',
  exercises: [],
  routines: [],
  suggested: [],
  filter: 'Todos',
  search: '',
  authMode: 'login',
  builder: null, // { id?, name, items: [{exercise_id,name,muscle_group,sets,reps}], q }
  session: null, // entreno guiado en curso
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
const fmtSets = (sets) => sets.map((s) => `${s.reps}×${fmtKg(s.weight)} kg`).join(' · ');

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
      el.hidden = mode === 'idle' || !!state.session || dlgOpen;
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
  $('#view').innerHTML = '<p class="muted">Cargando…</p>';
  try {
    [state.exercises, state.routines, state.suggested] = await Promise.all([
      api('/exercises'),
      api('/routines'),
      api('/routines/suggested'),
    ]);
    render();
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

// ---------- Navegación ----------
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  if (state.session) {
    if (!state.session.finished && !confirm('¿Salir del entreno en curso? Lo que no hayas guardado se perderá.')) return;
    state.session = null;
    updateAwake();
  }
  state.tab = b.dataset.tab;
  render();
});

function render() {
  document.querySelectorAll('.tab').forEach((t) => {
    if (t.dataset.tab === state.tab) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
const views = {
  exercises: viewExercises,
  routines: viewRoutines,
  suggested: viewSuggested,
  history: viewHistory,
  records: viewRecords
};

  
  views[state.tab]();
  renderRest();
}

// ---------- Series: editor compartido (ventana de ejercicio y entreno guiado) ----------
const blankRow = () => ({ reps: '10', weight: '', done: false });

function initialRows(history, targetSets = 0) {
  const last = history[0];
  const rows = last
    ? last.sets.map((s) => ({ reps: s.reps, weight: s.weight, done: false }))
    : Array.from({ length: Math.max(targetSets, 3) }, blankRow);
  if (last && targetSets && rows.length < targetSets) {
    const base = rows[rows.length - 1];
    while (rows.length < targetSets) rows.push({ ...base });
  }
  return rows;
}

const cleanSets = (rows) =>
  rows
    .map((r) => ({ reps: parseInt(r.reps, 10), weight: parseFloat(String(r.weight).replace(',', '.')) || 0 }))
    .filter((s) => Number.isInteger(s.reps) && s.reps > 0);

const lastBlock = (history) =>
  history.length
    ? `<div class="last">${history
        .slice(0, 3)
        .map((h) => `<div><b>${fmtShort(h.performed_at)}:</b> ${esc(fmtSets(h.sets))}</div>`)
        .join('')}</div>`
    : '<div class="last">Primera vez con este ejercicio. ¡A por ello!</div>';

// Dibuja las filas de series dentro de "root". Las modificaciones se guardan en "rows".
function mountSetEditor(root, rows) {
  const draw = () => {
  root.innerHTML = `
    <div class="rep-presets">
      <span>Repeticiones para todas:</span>
      ${[6, 8, 10, 12, 15].map(n => `
        <button class="chip-s" data-reps="${n}" type="button"
          aria-pressed="${rows.every(r => Number(r.reps) === n)}">${n}</button>
      `).join('')}
    </div>
    <div class="set-grid">
      <span class="h">Serie</span><span class="h">Reps</span><span class="h">Kg</span><span class="h">Hecha</span><span></span>
      ${rows
        .map(
          (r, i) => `<span class="set-n">${i + 1}</span>
        <input inputmode="numeric" data-i="${i}" data-k="reps" value="${esc(r.reps)}" aria-label="Repeticiones serie ${i + 1}">
        <input inputmode="decimal" data-i="${i}" data-k="weight" value="${esc(r.weight)}" aria-label="Peso serie ${i + 1}">
        <button class="check${r.done ? ' on' : ''}" data-check="${i}" type="button" aria-pressed="${!!r.done}"
          aria-label="Serie ${i + 1} hecha: empezar descanso">✓</button>
        <button class="x" data-del="${i}" type="button" aria-label="Quitar serie ${i + 1}">✕</button>`
        )
        .join('')}
    </div>
    <button class="btn btn-small" data-add-set type="button" style="margin-top:12px">Añadir serie</button>`;
  };
  draw();

  root.addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) rows[i][e.target.dataset.k] = e.target.value;
  });
  root.addEventListener('click', (e) => {
    const preset = e.target.closest('[data-reps]');
if (preset) {
  rows.forEach(r => r.reps = preset.dataset.reps);
  draw();
  return;
}
    const del = e.target.closest('[data-del]');
    const chk = e.target.closest('[data-check]');
    if (del) {
      rows.splice(Number(del.dataset.del), 1);
      if (!rows.length) rows.push(blankRow());
      draw();
    } else if (chk) {
      const r = rows[Number(chk.dataset.check)];
      r.done = !r.done;
      if (r.done) restStart();
      draw();
    } else if (e.target.closest('[data-add-set]')) {
      const prev = rows[rows.length - 1] || blankRow();
      rows.push({ reps: prev.reps, weight: prev.weight, done: false });
      draw();
    }
  });
}

// ---------- Vista: Ejercicios ----------
function viewExercises() {
  const q = state.search.trim().toLowerCase();
  const list = state.exercises.filter(
    (e) => (state.filter === 'Todos' || e.muscle_group === state.filter) && e.name.toLowerCase().includes(q)
  );

  $('#view').innerHTML = `
    <div class="view-head"><h2>Ejercicios</h2><span class="muted">Toca uno para apuntar tus series</span></div>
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
                <span class="name">${esc(e.name)}</span><span class="meta">${esc(e.muscle_group)}${e.custom ? ' · tuyo' : ''}</span></button></li>`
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
      <button class="btn" type="submit">Añadir ejercicio</button>
    </form>`;

  document.querySelectorAll('[data-f]').forEach((b) =>
    b.addEventListener('click', () => {
      state.filter = b.dataset.f;
      viewExercises();
    })
  );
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
  $('#add-ex').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const ex = await api('/exercises', { method: 'POST', body: { name: f.name.value, muscle_group: f.group.value } });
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
async function openLogger(ex, routineId = null, targetSets = 0) {
  const dlg = $('#logger');
  let history;
  try {
    history = await api(`/exercises/${ex.id}/history`);
  } catch (err) {
    toast(err.message, true);
    return;
  }
  const rows = initialRows(history, targetSets);

  dlg.innerHTML = `
    <div class="dlg-head">${plate(ex.muscle_group)}<h3>${esc(ex.name)}</h3>
      <button class="x" id="dlg-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      ${lastBlock(history)}
      <div id="dlg-editor"></div>
      <div class="rest" data-rest></div>
    </div>
    <div class="dlg-foot">
      <button class="btn" id="dlg-cancel" type="button">Cancelar</button>
      <button class="btn btn-primary" id="dlg-save" type="button">Guardar series</button>
    </div>`;

  mountSetEditor($('#dlg-editor', dlg), rows);
  $('#dlg-close', dlg).onclick = $('#dlg-cancel', dlg).onclick = () => dlg.close();
  $('#dlg-save', dlg).onclick = async () => {
    const btn = $('#dlg-save', dlg);
    btn.disabled = true;
    try {
      const r = await api('/logs', {
        method: 'POST',
        body: { exercise_id: ex.id, routine_id: routineId, sets: rows },
      });
     
dlg.close();

const records = [];
if (r.records?.weight) records.push('🏋️ Récord de peso');
if (r.records?.reps) records.push('🔁 Récord de repeticiones');
if (r.records?.volume) records.push('📈 Récord de volumen');

if (records.length) {
  toast(`🏆 ¡NUEVO RÉCORD PERSONAL! ${records.join(' · ')}`);
} else {
  toast(`${r.sets} ${r.sets === 1 ? 'serie guardada' : 'series guardadas'}`);
}

    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };

  dlg.showModal();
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
      openLogger({ id: item.exercise_id, name: item.name, muscle_group: item.muscle_group }, r.id, item.target_sets);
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
  viewSession();
  window.scrollTo({ top: 0 });
}

async function viewSession() {
  const s = state.session;
  if (s.finished) return viewSummary();
  const r = s.routine;
  const n = r.exercises.length;
  const i = s.i;
  const ex = r.exercises[i];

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
  if (!s.rows[i]) s.rows[i] = initialRows(s.hist[i], ex.target_sets);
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
        ${lastBlock(s.hist[i])}
        ${saved ? `<div class="last"><b>Guardado.</b> ${esc(fmtSets(saved))}</div>` : '<div id="s-editor"></div>'}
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

  if (!saved) mountSetEditor($('#s-editor'), s.rows[i]);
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
  body: {
    exercise_id: ex.exercise_id,
    routine_id: r.id,
    sets: s.rows[i]
  }
});

s.saved[i] = cleanSets(s.rows[i]);
delete s.skipped[i];

const records = [];
if (result.records?.weight) records.push('🏋️ Peso');
if (result.records?.reps) records.push('🔁 Repeticiones');
if (result.records?.volume) records.push('📈 Volumen');

if (records.length) {
  toast(`🏆 ¡NUEVO RÉCORD! ${records.join(' · ')}`);
} else {
  toast('Ejercicio guardado');
}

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
  const setsN = items.reduce((a, d) => a + (d.sets ? d.sets.length : 0), 0);
  const volume = items.reduce((a, d) => a + (d.sets ? d.sets.reduce((x, t) => x + t.reps * t.weight, 0) : 0), 0);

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
          <div class="name">${esc(d.e.name)}<div class="sets-text">${d.sets ? esc(fmtSets(d.sets)) : 'Saltado'}</div></div></div></li>`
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

function lineChart(pts, aria) {
  const W = 360, H = 190, L = 40, R = 14, T = 14, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const ys = pts.map((p) => p.y);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max((hi - lo) * 0.2, hi * 0.04, 1);
  const sc = niceScale(Math.max(0, lo - pad), hi + pad, 4);
  const X = (i) => (pts.length === 1 ? L + iw / 2 : L + (i * iw) / (pts.length - 1));
  const Y = (v) => T + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
  const grid = sc.ticks
    .map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t).toFixed(1)}" y2="${Y(t).toFixed(1)}" class="c-grid"/>
      <text x="${L - 6}" y="${(Y(t) + 4).toFixed(1)}" class="c-tick" text-anchor="end">${fmtTick(t)}</text>`)
    .join('');
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(' ');
  const area = pts.length > 1
    ? `<path d="${path} L${X(pts.length - 1).toFixed(1)} ${T + ih} L${X(0).toFixed(1)} ${T + ih} Z" class="c-area"/>` : '';
  const showAll = pts.length <= 30;
  const dots = pts.map((p, i) => {
    const last = i === pts.length - 1;
    if (!showAll && !p.pr && !last) return '';
    if (p.pr) return `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="5.5" class="c-pr"/>`;
    return `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${last ? 4.5 : 3}" class="c-dot${last ? ' last' : ''}"/>`;
  }).join('');
  const hits = pts.map((p, i) =>
    `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="11" class="c-hit-dot" data-tip="${esc(p.tip)}" tabindex="0"/>`).join('');
  const idx = [...new Set([0, Math.floor((pts.length - 1) / 2), pts.length - 1])];
  const xl = idx.map((i) => {
    const anchor = pts.length === 1 ? 'middle' : i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle';
    return `<text x="${X(i).toFixed(1)}" y="${H - 8}" class="c-tick" text-anchor="${anchor}">${esc(pts[i].label)}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${grid}${area}
    <path d="${path}" class="c-line"/>${dots}${xl}${hits}</svg>`;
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
const rec = { data: [], q: '', group: 'Todos', sort: 'e1rm' };

function recHeadline(r) {
  if (r.e1rm !== null) return { label: '1RM estimado', value: `${fmt1(r.e1rm)} kg` };
  if (r.maxWeight > 0) return { label: 'Peso máximo', value: `${fmtKg(r.maxWeight)} kg` };
  return { label: 'Máx. repeticiones', value: `${r.maxReps}` };
}
const recDelta = (r) => (r.e1rm !== null && r.firstE1rm !== null ? Math.round((r.e1rm - r.firstE1rm) * 10) / 10 : null);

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
    rec.data.filter((r) => (rec.group === 'Todos' || r.muscle_group === rec.group) && r.name.toLowerCase().includes(q))
  );
  if (!list.length) return '<div class="empty">Ningún ejercicio coincide con la búsqueda.</div>';
  return `<div class="rgrid">${list.map((r) => {
    const h = recHeadline(r);
    const d = recDelta(r);
    const trend = r.sessions.map((s) => s.e1rm).filter((v) => v !== null);
    const pr = r.prDates.length && Date.now() - new Date(r.prDates[r.prDates.length - 1]) < 14 * 86400000;
    return `<button class="rcard" data-rx="${r.exercise_id}" style="--c:${GROUP_COLORS[r.muscle_group] || '#888'}">
      <span class="rc-top">${plate(r.muscle_group)}<span class="rc-name">${esc(r.name)}</span></span>
      <span class="rc-label">${h.label}${pr ? ' <span class="badge">🏆 reciente</span>' : ''}</span>
      <span class="rc-value">${esc(h.value)}</span>
      ${r.maxWeight > 0 ? `<span class="rc-marks"><span>Peso máx. <b>${fmtKg(r.maxWeight)} kg</b></span><span>Volumen máx. <b>${fmtInt(r.maxVolume)}</b></span></span>` : ''}
      ${spark(trend.length >= 2 ? trend : r.sessions.map((s) => s.maxWeight))}
      <span class="rc-foot">${d !== null && d !== 0
        ? `<b class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲ +' : '▼ '}${fmtKg(d)} kg</b>`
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
    ? chartBox('Récords de 1RM por mes', barChart(months, 'Récords de 1RM batidos por mes'), `${prs30} récord${prs30 === 1 ? '' : 's'} en los últimos 30 días`,
        'Cada vez que superas tu mejor 1RM estimado en un ejercicio.')
    : `<figure class="chart"><figcaption>Récords de 1RM por mes</figcaption><p class="muted chart-empty">Aún no has superado tu mejor 1RM en ningún ejercicio. Cuando lo hagas, lo verás aquí.</p></figure>`;

  $('#view').innerHTML = `
    <div class="view-head"><h2>Mis récords 🏆</h2><span class="muted">${data.length} ejercicios</span></div>
    <div class="stats">
      <div class="stat"><b>${prs30}</b><span>récords en 30 días</span></div>
      <div class="stat"><b>${totalPr}</b><span>récords en total</span></div>
      <div class="stat wide"><b>${top ? `${fmt1(top.e1rm)} kg` : '—'}</b><span>${top ? `mejor 1RM · ${esc(top.name)}` : 'aún sin 1RM estimado'}</span></div>
    </div>

    <details class="panel" open>
      <summary>Panorama</summary>
      <div class="chart-grid">
        <figure class="chart"><figcaption>Tus mayores 1RM estimados (kg)</figcaption>
          ${hbars || '<p class="muted chart-empty">Apunta series con peso para ver tus 1RM.</p>'}</figure>
        ${prChart}
      </div>
    </details>

    <div class="filters">
      <button class="chip all" data-rg="Todos" aria-pressed="${rec.group === 'Todos'}">Todos</button>
      ${GROUPS.map((g) => `<button class="chip" data-rg="${g}" aria-pressed="${rec.group === g}">${plate(g)}${g}</button>`).join('')}
    </div>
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
    <p class="chart-note foot">1RM estimado con la fórmula de Epley: peso × (1 + repeticiones ÷ 30). Solo cuentan series de hasta ${EPLEY_MAX_REPS} repeticiones.</p>`;

  $('#rec-sort').value = rec.sort;
  const refresh = () => ($('#rec-list').innerHTML = recCards());
  $('#rec-search').addEventListener('input', (e) => { rec.q = e.target.value; refresh(); });
  $('#rec-sort').addEventListener('change', (e) => { rec.sort = e.target.value; refresh(); });
  document.querySelectorAll('[data-rg]').forEach((b) =>
    b.addEventListener('click', () => {
      rec.group = b.dataset.rg;
      document.querySelectorAll('[data-rg]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      refresh();
    })
  );
  $('#rec-list').addEventListener('click', (e) => {
    const c = e.target.closest('[data-rx]');
    if (c) openRecordDetail(rec.data.find((r) => r.exercise_id === Number(c.dataset.rx)));
  });
}

function openRecordDetail(r) {
  if (!r) return;
  const dlg = $('#detail');
  const all = r.sessions;
  const sess = all.slice(-40);
  const multiYear = new Date(sess[0].date).getFullYear() !== new Date(sess[sess.length - 1].date).getFullYear();
  const lab = (d) => new Date(d).toLocaleDateString('es-ES', multiYear ? { day: 'numeric', month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });
  const sliced = all.length > sess.length ? `Últimas ${sess.length} sesiones de ${all.length}.` : '';

  // Evolución: 1RM estimado → si no hay, peso máximo → si tampoco, repeticiones totales
  let evoTitle, pts, unit;
  if (r.e1rm !== null) {
    evoTitle = 'Evolución del 1RM estimado (kg)';
    let best = -1;
    pts = sess.filter((s) => s.e1rm !== null).map((s) => {
      const isPr = best >= 0 && s.e1rm > best;
      best = Math.max(best, s.e1rm);
      return { y: s.e1rm, label: lab(s.date), pr: isPr, tip: `${lab(s.date)} · 1RM est. ${fmt1(s.e1rm)} kg (${s.topSet.reps} × ${fmtKg(s.topSet.weight)} kg)${isPr ? ' · 🏆 récord' : ''}` };
    });
    // el "mejor anterior" debe contar también sesiones fuera de la ventana
    const before = all.slice(0, all.length - sess.length).map((s) => s.e1rm).filter((v) => v !== null);
    if (before.length && pts.length && pts[0].pr === false && pts[0].y > Math.max(...before)) pts[0].pr = true;
  } else if (r.maxWeight > 0) {
    evoTitle = 'Peso máximo por sesión (kg)';
    pts = sess.map((s) => ({ y: s.maxWeight, label: lab(s.date), tip: `${lab(s.date)} · ${fmtKg(s.maxWeight)} kg` }));
  } else {
    evoTitle = 'Repeticiones totales por sesión';
    pts = sess.map((s) => ({ y: s.totalReps, label: lab(s.date), tip: `${lab(s.date)} · ${s.totalReps} repeticiones` }));
  }
  const evo = chartBox(evoTitle, lineChart(pts, evoTitle), pts[pts.length - 1].tip, sliced);

  const hasWeight = r.maxWeight > 0;
  const vol = hasWeight
    ? chartBox('Volumen por sesión (kg × reps)',
        barChart(sess.map((s) => ({ v: s.volume, label: lab(s.date), tip: `${lab(s.date)} · ${fmtInt(s.volume)} kg · ${s.sets} series`, color: s.volume === r.maxVolume ? CH.gold : CH.accent })), 'Volumen por sesión'),
        `Mejor sesión: ${fmtInt(r.maxVolume)} kg · ${fmtShort(r.maxVolumeDate)}`, sliced)
    : '';

  const wbr = r.weightByReps.filter((p) => p.weight > 0 && p.reps <= 20);
  const strength = wbr.length > 1
    ? chartBox('Tu peso máximo según las repeticiones',
        barChart(wbr.map((p) => ({ v: p.weight, label: `${p.reps}`, tip: `${p.reps} rep${p.reps === 1 ? '' : 's'}: ${fmtKg(p.weight)} kg · ${fmtShort(p.date)}` })), 'Peso máximo por número de repeticiones', { color: GROUP_COLORS[r.muscle_group] }),
        'Toca una barra', 'Eje horizontal: nº de repeticiones de la serie.')
    : '';

  const loads = r.e1rm !== null
    ? `<h4>Cargas estimadas</h4><div class="rms">${[1, 2, 3, 5, 8, 10].map((n) => {
        const pct = n === 1 ? 1 : 1 / (1 + n / 30);
        return `<div class="rm"><span>${n} rep${n === 1 ? '' : 's'}</span><b>${fmtKg(Math.round(r.e1rm * pct * 2) / 2)} kg</b><small>${Math.round(pct * 100)}%</small></div>`;
      }).join('')}</div>` : '';

  // Repeticiones máximas por peso, como barras: de más pesado a más ligero (4 primeras y "Ver todos")
  const wRows = hasWeight ? [...r.repsByWeight].reverse() : [];
  const topReps = Math.max(1, ...wRows.map((p) => p.reps));
  const repBar = (p) => `<div class="bar-row" title="${esc(fmtShort(p.date))}">
      <span class="bar-k">${p.weight > 0 ? `${fmtKg(p.weight)} kg` : 'Sin peso'}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${Math.max(4, (p.reps / topReps) * 100)}%"></span></span>
      <span class="bar-v">${p.reps}</span></div>`;
  const byWeight = wRows.length
    ? `<h4>Repeticiones máximas por peso</h4>
       <div class="bars" style="--c:${GROUP_COLORS[r.muscle_group] || '#888'}">${wRows.slice(0, 4).map(repBar).join('')}
       ${wRows.length > 4 ? `<details class="more-bars"><summary>Ver todos (${wRows.length})</summary>${wRows.slice(4).map(repBar).join('')}</details>` : ''}</div>`
    : '';

  const stat = (b, s) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`;
  dlg.innerHTML = `
    <div class="dlg-head">${plate(r.muscle_group)}<h3>${esc(r.name)}</h3>
      <button class="x" id="det-close" aria-label="Cerrar">✕</button></div>
    <div class="dlg-body">
      <div class="stats">
        ${r.e1rm !== null ? stat(`${fmt1(r.e1rm)} kg`, `1RM est. · ${r.e1rmSet.reps} × ${fmtKg(r.e1rmSet.weight)} kg · ${fmtShort(r.e1rmDate)}`) : ''}
        ${hasWeight ? stat(`${fmtKg(r.maxWeight)} kg`, `peso máx. · ${fmtShort(r.maxWeightDate)}`) : ''}
        ${hasWeight ? stat(fmtInt(r.maxVolume), `mejor volumen · ${fmtShort(r.maxVolumeDate)}`) : ''}
        ${stat(r.maxReps, `máx. reps en una serie · ${fmtShort(r.maxRepsDate)}`)}
      </div>
      ${evo}${vol}${strength}${loads}${byWeight}
    </div>`;
  $('#det-close', dlg).onclick = () => dlg.close();
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
  dlg.showModal();
  dlg.querySelector('.dlg-body').scrollTop = 0;
}

// ---------- Vista: Historial ----------
const hist = { q: '', group: 'Todos', pr: false, items: [], hasMore: false, loading: false, seq: 0 };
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
  for (const l of logs) if (new Date(l.t) >= since) bySets[l.g] = (bySets[l.g] || 0) + l.s;
  const parts = GROUPS.filter((g) => bySets[g]).map((g) => ({ label: g, value: bySets[g], color: GROUP_COLORS[g], tip: '' }));
  const totalSets = parts.reduce((a, p) => a + p.value, 0);
  parts.forEach((p) => (p.tip = `${p.label}: ${p.value} series (${Math.round((p.value / totalSets) * 100)}%)`));

  return { days, wk, prevWk, streak, v7, vPrev7, prs30, weeks, dow, parts, totalSets };
}

function histCharts(st) {
  const hm = heatmap(st.days);
  const delta = st.vPrev7 ? Math.round(((st.v7 - st.vPrev7) / st.vPrev7) * 100) : null;
  const tiles = `<div class="stats">
    <div class="stat"><b>${st.wk.n}</b><span>${st.wk.n === 1 ? 'día' : 'días'} esta semana${st.prevWk.n ? ` · ${st.prevWk.n} la anterior` : ''}</span></div>
    <div class="stat"><b>${st.streak}</b><span>${st.streak === 1 ? 'semana' : 'semanas'} seguidas</span></div>
    <div class="stat"><b>${fmtInt(st.v7)}</b><span>kg en 7 días${delta !== null ? ` · <em class="${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲ +' : '▼ '}${delta}%</em>` : ''}</span></div>
    <div class="stat"><b>${st.prs30 === null ? '…' : st.prs30}</b><span>🏆 récords en 30 días</span></div>
  </div>`;
  const donutBlock = st.parts.length
    ? chartBox('Series por grupo (30 días)', `<div class="donut-wrap">${donut(st.parts, String(st.totalSets), 'series', 'Reparto de series por grupo muscular')}
        <ul class="legend">${st.parts.map((p) => `<li><i style="background:${p.color}"></i>${p.label}<b>${Math.round((p.value / st.totalSets) * 100)}%</b></li>`).join('')}</ul></div>`,
        'Toca un trozo del anillo')
    : `<figure class="chart"><figcaption>Series por grupo (30 días)</figcaption><p class="muted chart-empty">No hay series en los últimos 30 días.</p></figure>`;
  return `${tiles}
    <details class="panel" open>
      <summary>Tu actividad</summary>
      <div class="chart-grid">
        ${chartBox(`Calendario de entrenos`, hm.svg, `${hm.trained} día${hm.trained === 1 ? '' : 's'} entrenado${hm.trained === 1 ? '' : 's'} en 20 semanas`, 'Más oscuro = más volumen ese día.').replace('<figure class="chart">', '<figure class="chart wide">')}
        ${chartBox('Volumen semanal (kg)', barChart(st.weeks, 'Volumen total por semana'), `Esta semana: ${fmtInt(st.weeks[11].v)} kg`, 'Últimas 12 semanas; la oscura es la actual.')}
        ${chartBox('¿Qué días entrenas?', barChart(st.dow, 'Entrenos por día de la semana'), 'Toca una barra')}
        ${donutBlock}
      </div>
    </details>`;
}

function histItem(l) {
  const sets = l.sets;
  let bestIdx = -1, bestV = -1;
  sets.forEach((s, i) => { const e = epley(s.weight, s.reps); if (e !== null && e > bestV) { bestV = e; bestIdx = i; } });
  const chips = sets.map((s, i) =>
    `<span class="sc${i === bestIdx ? ' best' : ''}">${s.weight > 0 ? `${fmtKg(s.weight)}<small>kg</small> × ${s.reps}` : `${s.reps}<small> reps</small>`}</span>`).join('');
  return `<li class="drow" style="--c:${GROUP_COLORS[l.muscle_group] || '#888'}">
    ${plate(l.muscle_group)}
    <div class="dmain">
      <div class="dname">${esc(l.name)}${l.is_pr ? ' <span class="badge pr">🏆 Récord</span>' : ''}</div>
      <div class="dsets">${chips}</div>
    </div>
    <div class="d1rm">${l.e1rm !== null ? `<b>${fmt1(l.e1rm)}</b><span>1RM est.</span>` : `<b>${fmtInt(l.volume)}</b><span>kg·reps</span>`}</div>
    <button class="x" data-del-log="${l.id}" aria-label="Borrar registro">✕</button>
  </li>`;
}

function histList() {
  if (!hist.items.length) {
    return hist.loading ? '<p class="muted">Cargando…</p>'
      : `<div class="empty">${hist.q || hist.group !== 'Todos' || hist.pr ? 'No hay registros con ese filtro.' : 'Aquí verás todo lo que entrenes.<br>Empieza apuntando series en la pestaña Ejercicios.'}</div>`;
  }
  const byDay = new Map();
  for (const l of hist.items) {
    const k = dayKey(l.performed_at);
    if (!byDay.has(k)) byDay.set(k, { date: l.performed_at, items: [] });
    byDay.get(k).items.push(l);
  }
  return [...byDay.values()].map((d) => {
    const sets = d.items.reduce((a, l) => a + l.sets.length, 0);
    const vol = d.items.reduce((a, l) => a + l.volume, 0);
    const prs = d.items.filter((l) => l.is_pr).length;
    const bySet = {};
    d.items.forEach((l) => (bySet[l.muscle_group] = (bySet[l.muscle_group] || 0) + l.sets.length));
    const bar = GROUPS.filter((g) => bySet[g]).map((g) => `<i style="flex:${bySet[g]};background:${GROUP_COLORS[g]}" title="${g}: ${bySet[g]} series"></i>`).join('');
    return `<section class="dcard">
      <header class="dhead">
        <div><h3 class="dtitle">${esc(fmtDay(d.date))}</h3>
          <div class="dsub">${d.items.length} ejercicio${d.items.length === 1 ? '' : 's'} · ${sets} series${vol ? ` · ${fmtInt(vol)} kg` : ''}${prs ? ` · 🏆 ${prs}` : ''}</div></div>
        <div class="dbar" aria-hidden="true">${bar}</div>
      </header>
      <ul class="dlist">${d.items.map(histItem).join('')}</ul>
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

async function viewHistory() {
  hist.q = ''; hist.group = 'Todos'; hist.pr = false;
  $('#view').innerHTML = `<div class="view-head"><h2>Historial</h2></div><p class="muted">Cargando…</p>`;
  let stats, recs = null;
  try {
    [stats, recs] = await Promise.all([api('/stats'), api('/records').catch(() => null)]);
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (state.tab !== 'history') return;
  const prDates = recs ? recs.flatMap((r) => r.prDates) : null;
  const st = histStats(stats.logs, prDates);

      $('#view').innerHTML = `
    <div class="view-head"><h2>Historial</h2><span class="muted">Todo lo que has entrenado</span></div>
    <label class="search"><span class="muted">Buscar ejercicio</span>
      <input id="h-search" type="search" placeholder="Press de banca, remo…"></label>
    <div class="filters">
      <button class="chip all" data-hg="Todos" aria-pressed="true">Todos</button>
      ${GROUPS.map((g) => `<button class="chip" data-hg="${g}" aria-pressed="false">${plate(g)}${g}</button>`).join('')}
      <button class="chip all" data-hpr aria-pressed="false">🏆 Solo récords</button>
    </div>
    <div id="h-list"></div>
    <div class="more"><button class="btn" id="h-more" hidden>Ver registros anteriores</button></div>
    ${stats.logs.length ? histCharts(st) : ''}`;

  $('#h-search').addEventListener('input', (e) => {
    hist.q = e.target.value;
    clearTimeout(histTimer);
    histTimer = setTimeout(() => histLoad(true), 280);
  });
  document.querySelectorAll('[data-hg]').forEach((b) =>
    b.addEventListener('click', () => {
      hist.group = b.dataset.hg;
      document.querySelectorAll('[data-hg]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      histLoad(true);
    })
  );
  $('[data-hpr]').addEventListener('click', (e) => {
    hist.pr = !hist.pr;
    e.currentTarget.setAttribute('aria-pressed', String(hist.pr));
    histLoad(true);
  });
  $('#h-more').addEventListener('click', () => histLoad(false));
  $('#h-list').addEventListener('click', async (e) => {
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
