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
// ---------- Vista: Mis récords ----------
async function viewRecords() {
  $('#view').innerHTML = `
    <div class="view-head"><h2>Mis récords 🏆</h2></div>
    <p class="muted">Cargando tus mejores marcas…</p>`;

  let records;

  try {
    records = await api('/records');
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }

  if (!records.length) {
    $('#view').innerHTML = `
      <div class="view-head"><h2>Mis récords 🏆</h2></div>
      <div class="empty">
        Todavía no tienes récords registrados.<br>
        ¡Empieza a entrenar y aquí aparecerán tus mejores marcas!
      </div>`;
    return;
  }

  $('#view').innerHTML = `
    <div class="view-head">
      <h2>Mis récords 🏆</h2>
      <span class="muted">${records.length} ejercicios</span>
    </div>

    ${records.map(r => `
      <section class="card">
        <div class="row">
          ${plate(r.muscle_group)}
          <div class="name">${esc(r.name)}</div>
        </div>

        <div class="day">🏋️ Peso máximo</div>
        <div class="sets-text">
          ${fmtKg(r.maxWeight)} kg
          ${r.maxWeightDate ? ` · ${fmtShort(r.maxWeightDate)}` : ''}
        </div>

        <div class="day">🔁 Máximas repeticiones por peso</div>
        <ul class="list">
          ${r.repsByWeight.map(p => `
            <li>
              <div class="row">
                <strong>${fmtKg(p.weight)} kg</strong>
                <span>${p.reps} repeticiones</span>
                <span class="muted">${fmtShort(p.date)}</span>
              </div>
            </li>
          `).join('')}
        </ul>

        <div class="day">📈 Mayor volumen en una sesión</div>
        <div class="sets-text">
          ${fmtKg(r.maxVolume)} kg·reps
          ${r.maxVolumeDate ? ` · ${fmtShort(r.maxVolumeDate)}` : ''}
        </div>
      </section>
    `).join('')}
  `;
}
// ---------- Vista: Historial ----------
async function viewHistory() {
  $('#view').innerHTML = '<div class="view-head"><h2>Historial</h2></div><p class="muted">Cargando…</p>';
  let logs;
  try {
    logs = await api('/history');
  } catch (err) {
    $('#view').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    return;
  }
  if (!logs.length) {
    $('#view').innerHTML = `<div class="view-head"><h2>Historial</h2></div>
      <div class="empty">Aquí verás todo lo que entrenes.<br>Empieza apuntando series en la pestaña Ejercicios.</div>`;
    return;
  }
  const byDay = new Map();
  for (const l of logs) {
    const key = new Date(l.performed_at).toDateString();
    if (!byDay.has(key)) byDay.set(key, { date: l.performed_at, items: [] });
    byDay.get(key).items.push(l);
  }
  $('#view').innerHTML =
    `<div class="view-head"><h2>Historial</h2><span class="muted">Últimos registros</span></div>` +
    [...byDay.values()]
      .map(
        (d) => `<div class="day">${esc(fmtDate(d.date))}</div>
        <ul class="list">${d.items
          .map(
            (l) => `<li><div class="row">${plate(l.muscle_group)}
              <div class="name">${esc(l.name)}<div class="sets-text">${esc(fmtSets(l.sets))}</div></div>
              <button class="x" data-del-log="${l.id}" aria-label="Borrar registro">✕</button></div></li>`
          )
          .join('')}</ul>`
      )
      .join('');

  document.querySelectorAll('[data-del-log]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('¿Borrar este registro?')) return;
      try {
        await api(`/logs/${btn.dataset.delLog}`, { method: 'DELETE' });
        toast('Registro borrado');
        viewHistory();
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
