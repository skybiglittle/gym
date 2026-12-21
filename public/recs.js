// ---------- Recomendaciones (botón "Mostrar recomendaciones") ----------
// Rangos: ACSM 2026. Subir reps o carga: Plotkin 2022. 1RM: Epley (estimación).
// Los pasos exactos (cuánto subir o bajar) son reglas prácticas.
function buildRec(history, { goal = 'musculo', range, sets = 0, kind = 'reps', easy = false, now = Date.now() }) {
  const h = workOnly(history);
  const n = Math.max(1, (sets || 3) - (easy ? 1 : 0));
  const why = [];
  if (!h.length) {
    return { text: 'Aún no hay datos. Haz 2 series suaves y busca un peso con el que te queden 2-3 reps en reserva. Apúntalo y la próxima vez te propondré números.', why };
  }
  const last = h[0].sets;
  const days = Math.floor((now - new Date(h[0].performed_at)) / 86400000);
  const fmtD = days <= 0 ? 'hoy' : days === 1 ? 'ayer' : `hace ${days} días`;
  if (kind === 'time' || kind === 'cardio') {
    const best = Math.max(...last.map((x) => x.reps));
    const reps = easy || days > 21 ? Math.max(1, Math.round(best * 0.9)) : best + (kind === 'time' ? 5 : Math.max(1, Math.round(best * 0.05)));
    const count = kind === 'cardio' ? 1 : n;
    why.push(`Tu mejor marca ${fmtD}: ${best} ${kind === 'time' ? 's' : 'min'}.`, 'Regla práctica: subir poco a poco; si es un día flojo o vuelves de un parón, un 10 % menos.');
    return { sets: count, reps, weight: last[0].weight || 0, rir: null, why, text: `${count} × ${reps} ${kind === 'time' ? 's' : 'min'}` };
  }
  const assisted = kind === 'assisted';
  const [lo, hi] = goal === 'fuerza' ? [4, 6] : range || (assisted ? [6, 10] : [8, 12]);
  const w = (assisted ? Math.min : Math.max)(...last.map((x) => x.weight));
  const work = last.filter((x) => x.weight === w);
  const min = Math.min(...work.map((x) => x.reps));
  const r = rirAvg(work);
  const step = w < 20 ? 1 : 2.5;
  const round = (v) => Math.max(0, Math.round(v / step) * step);
  const harder = assisted ? round(w - (w >= 20 ? 5 : 2.5)) : nextLoad(w);
  const lighter = (p) => (assisted ? round(w * (1 + p) || step) : round(w * (1 - p)));
  let weight = w;
  let reps = Math.min(hi, Math.max(lo, min + 1));
  why.push(`Última sesión (${fmtD}): ${min} reps con ${fmtKg(w)} kg${assisted ? ' de ayuda' : ''}${r === null ? '; sin RIR apuntado' : `, RIR ${fmtRir(r)}`}.`);

  // 1RM estimado (Epley), sumando el RIR; solo hasta 12 reps
  const e1 = Math.max(0, ...work.map((x) => (x.weight > 0 && x.reps + (x.rir || 0) <= 12 ? x.weight * (1 + (x.reps + (x.rir || 0)) / 30) : 0)));
  const top = (q) => (assisted ? Math.min : Math.max)(...q.sets.map((x) => x.weight));
  const stalled = h.length >= 3 && h.slice(0, 3).every((q) => top(q) === w) && h.slice(0, 2).every((s, i) => {
    const vol = (q) => q.sets.reduce((a, x) => a + x.reps * (assisted ? 1 : x.weight || 1), 0);
    return vol(s) <= vol(h[i + 1]);
  });

  if (days > 21) {
    weight = lighter(0.1);
    reps = lo;
    why.push('Más de 3 semanas sin hacerlo: empiezo un 10 % más suave (regla práctica).');
  } else if (goal === 'fuerza' && !assisted && e1 && (min > hi || w < e1 * 0.75)) {
    weight = round(e1 * 0.8);
    reps = 5;
    why.push(`Tu 1RM estimado es ${fmtKg(Math.round(e1))} kg; para fuerza uso cerca del 80 %.`);
  } else if (min >= hi) {
    const twice = h[1] && top(h[1]) === w && h[1].sets.filter((x) => x.weight === w).every((x) => x.reps >= hi);
    if (!twice && !(r !== null && r >= 2)) {
      reps = hi;
      why.push('Llegaste al tope una vez y sin margen claro: repite antes de subir (ACSM 2009 pide 2 sesiones).');
    } else {
      weight = harder;
      reps = lo;
      why.push(`Llegaste al tope del rango (${lo}-${hi}): toca ${assisted ? 'quitar ayuda' : 'subir peso'} (cuánto, es regla práctica).`);
    }
  } else if (stalled) {
    weight = lighter(0.1);
    reps = hi;
    why.push('Dos sesiones sin mejorar: baja un 10 % y vuelve a construir (regla práctica).');
  } else if (r !== null && r >= 4) {
    weight = harder;
    reps = Math.min(hi, Math.max(lo, min));
    why.push('Te sobraban muchas reps: la carga se quedaba corta.');
  } else if (min < lo) {
    reps = lo;
    why.push(`Aún no llegas a ${lo} reps: mismo peso hasta conseguirlo.`);
  } else {
    why.push('Mismo peso y una repetición más.');
  }
  if (easy) {
    weight = assisted ? round(weight * 1.1 || step) : round(weight * 0.92);
    why.push('Día flojo: una serie menos y carga algo más suave (regla práctica).');
  }
  const unit = assisted ? 'kg de ayuda' : 'kg';
  const bodyOnly = !assisted && !weight;
  if (bodyOnly) reps = easy ? Math.max(1, min - 1) : min + 1;
  const warm = !assisted && weight >= 20 ? `Calentamiento: ${fmtKg(round(weight * 0.5))} kg × 8 y ${fmtKg(round(weight * 0.75))} kg × 4.` : '';
  return {
    sets: n, reps, weight, rir: '2-3', warm, why,
    rest: goal === 'fuerza' ? '2-3 min' : '90 s o más',
    text: `${n} series × ${reps} reps ${bodyOnly ? 'con tu peso' : `con ${fmtKg(weight)} ${unit}`}`,
  };
}

function mountRecs(box, { history, range, sets, kind, rows }) {
  if (!box) return;
  let open = false, why = false, easy = false;
  const strength = kind === 'reps' || kind === 'assisted';
  const draw = () => {
    const goal = store.get('goal', 'musculo');
    const rec = open ? buildRec(history, { goal, range, sets, kind, easy }) : null;
    const chip = (attr, on, label) => `<button type="button" class="chip-s" ${attr} aria-pressed="${on}">${label}</button>`;
    box.innerHTML = `<button type="button" class="btn btn-small" data-r="open" aria-expanded="${open}">${open ? 'Ocultar recomendaciones' : 'Mostrar recomendaciones'}</button>
    ${rec ? `<div class="last rec">
      <div class="rec-chips">${strength ? chip('data-r="musculo"', goal === 'musculo', 'Músculo') + chip('data-r="fuerza"', goal === 'fuerza', 'Fuerza') : ''}${history.length ? chip('data-r="easy"', easy, 'Hoy estoy flojo') : ''}</div>
      <p class="rec-main">${rec.text}</p>
      ${rec.rir ? `<p>Deja ${rec.rir} reps en reserva. Descansa ${rec.rest}.</p>` : ''}
      ${rec.warm ? `<p>${rec.warm}</p>` : ''}
      ${rec.sets ? '<button type="button" class="btn btn-small btn-primary" data-r="use">Usar estos valores</button>' : ''}
      ${rec.why.length ? `<button type="button" class="link" data-r="why" aria-expanded="${why}">${why ? 'Ocultar por qué' : 'Ver por qué'}</button>` : ''}
      ${why && rec.why.length ? `<ul>${rec.why.map((t) => `<li>${t}</li>`).join('')}</ul><p class="muted">Orientación para adultos sanos. Con dolor o lesión, consulta a un profesional.</p>` : ''}
    </div>` : ''}`;
  };
  box.onclick = (e) => {
    const a = e.target.closest('[data-r]')?.dataset.r;
    if (!a) return;
    if (a === 'open') open = !open;
    else if (a === 'why') why = !why;
    else if (a === 'easy') easy = !easy;
    else if (a === 'musculo' || a === 'fuerza') store.set('goal', a);
    else if (a === 'use') {
      const rec = buildRec(history, { goal: store.get('goal', 'musculo'), range, sets, kind, easy });
      const warm = rows.filter((x) => x.warmup);
      rows.splice(0, rows.length, ...warm, ...Array.from({ length: rec.sets }, () => ({ reps: rec.reps, weight: rec.weight, rir: '', done: false })));
      // editor nuevo para no duplicar los eventos del anterior
      const old = box.parentElement.querySelector('#dlg-editor, #s-editor');
      if (old) {
        const fresh = old.cloneNode(false);
        old.replaceWith(fresh);
        mountSetEditor(fresh, rows, kind);
        toast('Valores puestos en tus series');
      }
    }
    draw();
  };
  draw();
}
