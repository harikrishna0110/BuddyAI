'use strict';
/* ============================================================
   Buddy: calories, macros, calories burned and deficit.
   Loaded before app.js and uses its helpers ($, esc, cap, store, DATA,
   render, routineFor, workoutFor, gymLog, columnChart, ...) at call time.

   Everything you tap (ate / skipped / extra food / run km / weight)
   is saved on this phone only, like the gym log.
   ============================================================ */

const NUT_DEFAULTS = {
  sex: 'male', age: 24, height_cm: 165, weight_kg: 80, activity_factor: 1.2, deficit_kcal: 500,
  protein_g_per_kg: 1.8, fat_pct: 0.25, gym_met: 5, gym_minutes: 65, run_default_minutes: 30, run_pace_min_per_km: 6.5,
};
const NUT_KEYS = ['kcal', 'p', 'c', 'f'];
const NUT_QUICK = ['whey', 'soya', 'paneer', 'hung_curd', 'sprouts', 'chana', 'tofu', 'milk', 'dahi'];
const NUT_GROUP_ORDER = ['Protein', 'Meals', 'Snacks'];

const nfmt = new Intl.NumberFormat('en-IN');
const kc = (v) => nfmt.format(Math.round(v || 0));
const gr = (v) => `${Math.round(v || 0)} g`;
const nZero = () => ({ kcal: 0, p: 0, c: 0, f: 0 });
const nAdd = (a, b, k = 1) => { for (const x of NUT_KEYS) a[x] += (+b?.[x] || 0) * k; return a; };
const r5 = (v) => Math.round(v / 5) * 5;
const r50 = (v) => Math.round(v / 50) * 50;
const qtyText = (q) => (Number.isInteger(q) ? String(q) : q.toFixed(1).replace(/\.0$/, ''));

/* ---------------- data from the PC ---------------- */
const nutProfile = () => ({ ...NUT_DEFAULTS, ...(DATA?.profile || {}) });
const nutFoods = () => DATA?.nutrition?.foods || [];
const nutFood = (id) => nutFoods().find((f) => f.id === id);
const nutPlan = (date) => DATA?.nutrition?.plan?.[dayKey(date)] || {};

/* ---------------- phone storage ---------------- */
function nutAll() { try { return JSON.parse(store.get('buddy.food') || '{}') || {}; } catch { return {}; } }
function nutDay(iso) {
  const d = nutAll()[iso] || {};
  d.meals = d.meals || {};
  d.extras = d.extras || [];
  return d;
}
function nutSaveDay(iso, day) {
  const all = nutAll();
  all[iso] = day;
  const keys = Object.keys(all).sort();
  while (keys.length > 120) delete all[keys.shift()];
  store.set('buddy.food', JSON.stringify(all));
}
function nutWeights() { try { return JSON.parse(store.get('buddy.weight') || '[]') || []; } catch { return []; } }
function nutSaveWeights(w) { store.set('buddy.weight', JSON.stringify(w.sort((a, b) => a.d.localeCompare(b.d)))); }
function nutWeight() { const w = nutWeights(); return w.length ? w[w.length - 1].kg : nutProfile().weight_kg; }

/* ---------------- activity & targets ---------------- */
function nutPlannedActivity(date) {
  const items = routineFor(date).filter((it) => !it.rest).map((it) => (it.what || '').toLowerCase());
  return {
    gym: !!workoutFor(date) || items.some((w) => /gym|weight|lift/.test(w)),
    run: items.some((w) => /\brun|jog/.test(w)),
  };
}
const nutGymMinutes = (date) => (date && workoutFor(date)?.duration_min) || nutProfile().gym_minutes;
const nutGymKcal = (w, min) => (nutProfile().gym_met - 1) * w * (min / 60); // net of resting burn
const nutRunKcal = (w, km) => 1.0 * w * km; // ~1 kcal per kg per km

function nutTargets() {
  const P = nutProfile();
  const w = nutWeight();
  const bmr = 10 * w + 6.25 * P.height_cm - 5 * P.age + (P.sex === 'female' ? -161 : 5);
  const base = bmr * P.activity_factor;
  const gymKcal = nutGymKcal(w, P.gym_minutes);
  const runKm = P.run_default_minutes / P.run_pace_min_per_km;
  const runKcal = nutRunKcal(w, runKm);
  let week = 0, gymDays = 0, runDays = 0;
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const a = nutPlannedActivity(d);
    if (a.gym) { week += gymKcal; gymDays++; }
    if (a.run) { week += runKcal; runDays++; }
  }
  const avgEx = week / 7;
  const maintenance = base + avgEx;
  const kcal = Math.max(r50(maintenance - P.deficit_kcal), r50(bmr));
  const p = r5(P.protein_g_per_kg * w);
  const f = r5((kcal * P.fat_pct) / 9);
  const c = Math.max(0, r5((kcal - p * 4 - f * 9) / 4));
  return { P, w, bmr, base, gymKcal, runKm, runKcal, avgEx, gymDays, runDays, maintenance, kcal, p, f, c, deficit: P.deficit_kcal };
}

/* ---------------- intake ---------------- */
function nutItemsTotal(items) {
  const t = nZero();
  for (const it of items || []) nAdd(t, nutFood(it.id), it.qty);
  return t;
}
function nutMeal(date, meal) {
  const est = nutPlan(date)[meal];
  const st = nutDay(localISO(date)).meals[meal] || {};
  if (st.s === 'skip') return { status: 'skip', m: nZero(), est };
  if (st.s === 'swap') return { status: 'swap', m: nutItemsTotal(st.items), est, items: st.items };
  if (!est || est.skip) return { status: est?.skip ? 'planned-skip' : 'none', m: nZero(), est };
  if (st.s === 'ate') return { status: 'ate', m: nAdd(nZero(), est), est };
  return { status: 'pending', m: nAdd(nZero(), est), est };
}
function nutIntake(date) {
  const eaten = nZero(), pending = nZero(), meals = {};
  for (const meal of mealsOf()) {
    const r = nutMeal(date, meal);
    meals[meal] = r;
    nAdd(r.status === 'pending' ? pending : eaten, r.m);
  }
  const extras = nutDay(localISO(date)).extras;
  nAdd(eaten, nutItemsTotal(extras));
  return { eaten, pending, total: nAdd(nAdd(nZero(), eaten), pending), meals, extras };
}

/* ---------------- calories burned ---------------- */
function nutExercise(date) {
  const T = nutTargets();
  const iso = localISO(date);
  const day = nutDay(iso);
  const plan = nutPlannedActivity(date);

  const full = nutGymKcal(T.w, nutGymMinutes(date));
  let frac = 0;
  const wo = workoutFor(date);
  if (iso === localISO(new Date()) && wo) {
    const log = gymLog(wo.key);
    const done = sum(Object.values(log.done).map((a) => a.filter(Boolean).length));
    frac = Math.min(1, done / (totalSets(wo) || 1));
  }
  if (day.gym === 'done') frac = 1;
  const gymOn = (plan.gym || day.gym === 'done') && day.gym !== 'skip';
  const gym = { planned: plan.gym, on: gymOn, skipped: day.gym === 'skip', full, frac, done: gymOn ? full * frac : 0, left: gymOn ? full * (1 - frac) : 0 };

  let run;
  if (day.run && (day.run.km || day.run.min)) {
    const km = day.run.km || day.run.min / T.P.run_pace_min_per_km;
    run = { planned: plan.run, on: true, logged: true, km, min: day.run.min || null, done: nutRunKcal(T.w, km), left: 0 };
  } else if (plan.run && !day.runSkip) {
    run = { planned: true, on: true, logged: false, km: T.runKm, done: 0, left: T.runKcal };
  } else {
    run = { planned: plan.run, on: false, skipped: !!day.runSkip, logged: false, done: 0, left: 0 };
  }
  return { gym, run };
}
function nutBurn(date) {
  const T = nutTargets();
  const ex = nutExercise(date);
  const iso = localISO(date), now = new Date(), today = localISO(now);
  const frac = iso < today ? 1 : iso > today ? 0 : (now.getHours() * 60 + now.getMinutes()) / 1440;
  const doneEx = ex.gym.done + ex.run.done;
  const leftEx = ex.gym.left + ex.run.left;
  return { T, ex, soFar: T.base * frac + doneEx, total: T.base + doneEx + leftEx, doneEx, leftEx };
}

function nutVerdict(deficit, T) {
  if (deficit > T.deficit + 350) {
    return { cls: 'warn', icon: '⚠️', text: `Deficit ≈ ${kc(deficit)} kcal: too big. Eat about ${kc(deficit - T.deficit)} kcal more (protein first) to protect muscle.` };
  }
  if (deficit >= T.deficit - 200) return { cls: 'good', icon: '✅', text: `Deficit ≈ ${kc(deficit)} kcal: on target (${kc(T.deficit)}).` };
  if (deficit >= 0) return { cls: 'mid', icon: '➖', text: `Deficit ≈ ${kc(deficit)} kcal: smaller than your ${kc(T.deficit)} target.` };
  return { cls: 'warn', icon: '⚠️', text: `About ${kc(-deficit)} kcal more than you burn today.` };
}

// Remember each day's totals so the 7-day view has history
function nutSnapshot(date) {
  const iso = localISO(date);
  const I = nutIntake(date), B = nutBurn(date);
  const day = nutDay(iso);
  day.snap = { in: Math.round(I.total.kcal), p: Math.round(I.total.p), burn: Math.round(B.total) };
  nutSaveDay(iso, day);
}

/* ---------------- small UI pieces ---------------- */
function nutMeter(I, target) {
  const scale = Math.max(target, I.total.kcal) * 1.06 || 1;
  const pct = (v) => Math.max(0, (v / scale) * 100);
  return `<div class="cal-meter" role="img" aria-label="${kc(I.eaten.kcal)} kcal eaten, ${kc(I.pending.kcal)} planned, target ${kc(target)}">
      ${I.eaten.kcal ? `<div class="seg-eaten" style="width:${pct(I.eaten.kcal)}%"></div>` : ''}
      ${I.pending.kcal ? `<div class="seg-planned" style="width:${pct(I.pending.kcal)}%"></div>` : ''}
      <div class="cal-target" style="left:${pct(target)}%"><span>target</span></div>
    </div>`;
}
function nutMacroBars(I, T) {
  const rows = [['Protein', 'p', T.p], ['Carbs', 'c', T.c], ['Fat', 'f', T.f]];
  return `<div class="macros">${rows.map(([name, k, tgt]) => {
    const e = I.eaten[k], pl = I.pending[k];
    const scale = Math.max(tgt, e + pl) || 1;
    return `<div class="macro">
      <div class="macro-head"><span>${name}</span><span class="num">${Math.round(e + pl)} <span class="muted">/ ${tgt} g</span></span></div>
      <div class="macro-bar"><div class="seg-eaten" style="width:${(e / scale) * 100}%"></div><div class="seg-planned" style="width:${(pl / scale) * 100}%"></div>
        <i style="left:${(tgt / scale) * 100}%"></i></div>
    </div>`;
  }).join('')}</div>`;
}
function nutItemLines(items) {
  const showUnit = (it) => it.unit && !/^\d/.test(it.unit) && !it.name.includes('(') && !it.name.toLowerCase().includes(it.unit.toLowerCase());
  return (items || []).map((it) => `<div class="food-line"><span>${qtyText(it.qty)} × ${esc(it.name)}${showUnit(it) ? ` <span class="muted">(${esc(it.unit)})</span>` : ''}</span>
      <span class="num muted">${kc(it.kcal)} kcal · ${Math.round(it.p)} g P</span></div>`).join('');
}
function nutLogItems(items) {
  return (items || []).map((it) => {
    const f = nutFood(it.id) || { name: it.id, kcal: 0, p: 0 };
    return { name: f.name, unit: f.unit, qty: it.qty, kcal: f.kcal * it.qty, p: f.p * it.qty };
  });
}

/* Meal card extras on the Today tab: estimate + Ate / Skip buttons */
function mealCardMeta(date, meal) {
  if (!DATA?.nutrition) return '';
  const iso = localISO(date);
  const r = nutMeal(date, meal);
  const planned = r.est && !r.est.skip;
  let line = '';
  if (r.status === 'skip') line = 'Skipped · 0 kcal';
  else if (r.status === 'swap') line = `Ate something else ≈ ${kc(r.m.kcal)} kcal · ${gr(r.m.p)} protein`;
  else if (planned) line = `≈ ${kc(r.est.kcal)} kcal · ${gr(r.est.p)} protein`;
  const btn = (act, label, on) => `<button class="mini-btn" data-nut="${act}" data-meal="${meal}" data-date="${iso}" aria-pressed="${!!on}">${label}</button>`;
  const btns = planned
    ? btn('ate', '✓ Ate', r.status === 'ate') + btn('skip', 'Skip', r.status === 'skip') + btn('swap', r.status === 'swap' ? 'Edit' : 'Other', r.status === 'swap')
    : btn('swap', r.status === 'swap' ? 'Edit' : '+ Log what I ate', r.status === 'swap');
  return `<div class="meal-meta">${line ? `<div class="meal-kcal ${r.status === 'ate' ? 'ok' : ''}">${line}</div>` : ''}<div class="meal-btns">${btns}</div></div>`;
}

/* Calorie summary card on the Today tab */
function calorieCard(date) {
  if (!DATA?.nutrition) return '';
  const I = nutIntake(date), B = nutBurn(date), T = B.T;
  const v = nutVerdict(B.total - I.total.kcal, T);
  const ex = [B.ex.gym.on ? `gym ${kc(B.ex.gym.full)}` : '', B.ex.run.on ? `run ${kc(B.ex.run.done || B.ex.run.left)}${B.ex.run.logged ? '' : ' (log km)'}` : ''].filter(Boolean).join(' · ');
  nutSnapshot(date);
  return `<section class="panel month-tile" id="go-food" role="button" tabindex="0">
      <div class="panel-head"><h2>🔥 Calories today</h2><span class="hint">Target ${kc(T.kcal)}</span></div>
      <div class="cal-top"><span class="cal-big">${kc(I.total.kcal)}</span>
        <span class="muted">kcal${I.pending.kcal ? ` · ${kc(I.eaten.kcal)} eaten + ${kc(I.pending.kcal)} planned` : ' eaten'}</span></div>
      ${nutMeter(I, T.kcal)}
      ${nutMacroBars(I, T)}
      <div class="verdict ${v.cls}">${v.icon} ${v.text}</div>
      <div class="hint">Burn today ≈ ${kc(B.total)} kcal${ex ? ` (${ex})` : ''} · Open Food ›</div>
    </section>`;
}

/* ============================================================ Food tab */
function renderFood() {
  const el = $('#view-food');
  if (!DATA?.nutrition) { el.innerHTML = '<p class="empty">No food data yet: run the updater on the PC.</p>'; return; }
  const now = new Date(), iso = localISO(now);
  const I = nutIntake(now), B = nutBurn(now), T = B.T;
  const day = nutDay(iso);
  nutSnapshot(now);

  const left = T.kcal - I.total.kcal;
  const deficit = B.total - I.total.kcal;
  const v = nutVerdict(deficit, T);

  // --- meals
  const meals = mealsOf().map((meal) => {
    const r = I.meals[meal];
    const planned = r.est && !r.est.skip;
    let body;
    if (r.status === 'swap') body = nutItemLines(nutLogItems(r.items));
    else if (planned) body = nutItemLines(r.est.items) + (r.est.alternatives ? `<div class="hint">Or: ${esc(r.est.alternatives.join(', '))}</div>` : '') + (r.est.notes ? `<div class="hint">${esc(r.est.notes.join(', '))}</div>` : '');
    else body = `<div class="hint">${r.est?.skip ? 'Skipping (from Menu)' : 'Not planned in the Menu'}</div>`;
    const kcal = r.status === 'pending' ? r.est.kcal : r.m.kcal;
    const p = r.status === 'pending' ? r.est.p : r.m.p;
    const tag = { ate: '✓ eaten', skip: 'skipped', swap: '✓ logged', pending: 'planned' }[r.status] || '';
    return `<div class="meal-block ${r.status}">
        <div class="meal-head"><span>${iconFor(meal)} ${cap(meal)} ${tag ? `<span class="tag">${tag}</span>` : ''}</span>
          <span class="num">${kc(kcal)} kcal · ${Math.round(p)} g P</span></div>
        ${r.status === 'skip' ? '' : body}
        ${mealCardMeta(now, meal).replace(/<div class="meal-kcal[^]*?<\/div>/, '')}
      </div>`;
  }).join('');

  // --- extras
  const extras = I.extras.length
    ? I.extras.map((x, i) => {
      const f = nutFood(x.id) || { name: x.id, kcal: 0, p: 0, unit: '' };
      return `<div class="food-line"><span>${qtyText(x.qty)} × ${esc(f.name)}</span>
          <span class="num muted">${kc(f.kcal * x.qty)} kcal · ${Math.round(f.p * x.qty)} g P <button class="x-btn" data-nut="del" data-i="${i}" aria-label="Remove ${esc(f.name)}">×</button></span></div>`;
    }).join('')
    : '<p class="hint">Tea, snacks, a protein shake… add anything that isn\'t in the Menu.</p>';

  // --- protein gap
  const gap = T.p - I.total.p;
  const quick = NUT_QUICK.map(nutFood).filter(Boolean);
  const proteinPanel = gap > 10 ? `<section class="panel">
      <h2>🥛 Protein short by about ${Math.round(gap)} g</h2>
      <p class="hint">To keep muscle while losing fat you need about ${T.p} g a day (${T.P.protein_g_per_kg} g per kg). Your Menu today has about ${Math.round(I.total.p)} g. Tap to log one:</p>
      <div class="chips">${quick.map((f) => `<button class="chip chip-btn" data-nut="quick" data-id="${f.id}">${esc(f.name.replace(/\s*\(.*\)/, ''))} <b>+${Math.round(f.p * f.default)} g</b></button>`).join('')}</div>
    </section>` : '';

  // --- burned
  const g = B.ex.gym, rn = B.ex.run;
  const gymRow = g.planned || g.on || g.skipped ? `<div class="burn-row">
      <span>🏋️ Gym <span class="muted">${g.skipped ? 'skipped' : g.frac >= 1 ? 'done' : g.frac > 0 ? `${Math.round(g.frac * 100)}% of sets ticked` : `planned · ${nutGymMinutes(now)} min`}</span></span>
      <span class="num">${g.on ? kc(g.full) : 0} kcal</span></div>
      <div class="btn-row tight">
        <button class="mini-btn" data-nut="gym-done" aria-pressed="${day.gym === 'done'}">✓ Done</button>
        <button class="mini-btn" data-nut="gym-skip" aria-pressed="${day.gym === 'skip'}">Skipped</button>
      </div>` : `<div class="burn-row"><span>🏋️ Gym <span class="muted">not today</span></span><button class="mini-btn" data-nut="gym-done">I trained</button></div>`;
  const runRow = `<div class="burn-row">
      <span>🏃 Run <span class="muted">${rn.logged ? `${qtyText(+rn.km.toFixed(1))} km${rn.min ? ` · ${rn.min} min` : ''}` : rn.on ? `planned ≈ ${qtyText(+rn.km.toFixed(1))} km (default)` : rn.skipped ? 'skipped' : 'not planned'}</span></span>
      <span class="num">${kc(rn.done || rn.left)} kcal</span></div>
    <div class="run-form">
      <input id="run-km" type="number" inputmode="decimal" step="0.1" min="0" placeholder="km" value="${day.run?.km || ''}" aria-label="Run distance in km">
      <span class="muted">or</span>
      <input id="run-min" type="number" inputmode="numeric" step="1" min="0" placeholder="min" value="${day.run?.min || ''}" aria-label="Run time in minutes">
      <button class="primary small" data-nut="run-save">Save run</button>
      ${rn.logged ? '<button class="mini-btn" data-nut="run-clear">Clear</button>' : rn.on ? '<button class="mini-btn" data-nut="run-skip">No run today</button>' : rn.skipped ? '<button class="mini-btn" data-nut="run-skip">Undo</button>' : ''}
    </div>`;

  // --- last 7 days
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const s = nutDay(localISO(d)).snap;
    const label = d.toLocaleDateString('en-IN', { weekday: 'short' });
    days.push({
      label, on: i === 0, value: s ? s.in : null, s,
      tip: s ? `<b>${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</b>
          <div class="tr"><span>Ate</span><span class="num">${kc(s.in)} kcal</span></div>
          <div class="tr"><span>Burned</span><span class="num">${kc(s.burn)} kcal</span></div>
          <div class="tr"><span>${s.burn >= s.in ? 'Deficit' : 'Surplus'}</span><span class="num">${kc(Math.abs(s.burn - s.in))} kcal</span></div>
          <div class="tr"><span>Protein</span><span class="num">${s.p} g</span></div>`
        : `<b>${d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</b><div>Not opened that day</div>`,
    });
  }
  const logged = days.filter((d) => d.s);
  const avgDef = logged.length ? sum(logged.map((d) => d.s.burn - d.s.in)) / logged.length : 0;

  // --- weight
  const ws = nutWeights();
  const wRows = ws.slice(-6).reverse().map((w, i, arr) => {
    const prev = arr[i + 1];
    const delta = prev ? w.kg - prev.kg : null;
    return `<div class="food-line"><span>${parseISO(w.d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
        <span class="num">${w.kg} kg ${delta != null ? `<span class="muted">${delta > 0 ? '+' : ''}${delta.toFixed(1)}</span>` : ''}
        <button class="x-btn" data-nut="weight-del" data-d="${w.d}" aria-label="Delete">×</button></span></div>`;
  }).join('');
  const perWeek = (T.deficit * 7) / 7700;
  const in4 = new Date(now); in4.setDate(now.getDate() + 28);
  const firstW = ws[0];

  const unknown = DATA.nutrition.unknown || [];

  $('#view-food').innerHTML = `
    <h1>Food &amp; calories</h1>
    <p class="sub">${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })} · estimates from your Menu</p>

    <section class="panel">
      <div class="hero-label">Eaten today${I.pending.kcal ? ' (incl. planned)' : ''}</div>
      <div class="hero-row"><span class="hero">${kc(I.total.kcal)}</span><span class="hero-of">/ ${kc(T.kcal)} kcal</span></div>
      ${nutMeter(I, T.kcal)}
      <div class="legend" style="margin-top:8px">
        <span><i class="sw" style="background:var(--accent)"></i>Eaten ${kc(I.eaten.kcal)}</span>
        <span><i class="sw sw-planned"></i>Planned ${kc(I.pending.kcal)}</span>
        <span class="amt">${left >= 0 ? `${kc(left)} kcal left` : `${kc(-left)} over target`}</span>
      </div>
      ${nutMacroBars(I, T)}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Meals</h2><span class="hint">tap ✓ when eaten</span></div>
      ${meals}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Extra food</h2><button class="ghost small" data-nut="add">+ Add food</button></div>
      ${extras}
    </section>

    ${proteinPanel}

    ${stkFoodPanels()}

    <section class="panel">
      <div class="panel-head"><h2>🔥 Burned today</h2><span class="hint">≈ ${kc(B.total)} kcal</span></div>
      <div class="burn-row"><span>Resting (BMR)</span><span class="num">${kc(T.bmr)} kcal</span></div>
      <div class="burn-row"><span>Daily activity <span class="muted">(desk / study day ×${T.P.activity_factor})</span></span><span class="num">${kc(T.base - T.bmr)} kcal</span></div>
      ${gymRow}
      ${runRow}
      <div class="burn-row total"><span>Total</span><span class="num">${kc(B.total)} kcal</span></div>
      <div class="verdict ${v.cls}">${v.icon} ${v.text}</div>
      <p class="hint">So far today ≈ ${kc(B.soFar)} kcal. Gym counts from the sets you tick in the Gym tab.</p>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Last 7 days</h2><span class="hint">${logged.length ? `avg deficit ${kc(avgDef)} kcal/day ≈ ${((avgDef * 7) / 7700).toFixed(2)} kg/week` : ''}</span></div>
      <div class="chart" id="chart-cal"></div>
      <p class="hint">Bars = kcal eaten (estimated). Target ${kc(T.kcal)} kcal. Tap a bar for burn and deficit.</p>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>⚖️ Weight</h2><span class="hint">${ws.length ? `${nutWeight()} kg${firstW && ws.length > 1 ? ` · ${(nutWeight() - firstW.kg) > 0 ? '+' : ''}${(nutWeight() - firstW.kg).toFixed(1)} kg since ${parseISO(firstW.d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}` : `${T.P.weight_kg} kg (from profile)`}</span></div>
      <div class="run-form">
        <input id="wt-kg" type="number" inputmode="decimal" step="0.1" min="30" max="250" placeholder="kg" aria-label="Weight in kg">
        <button class="primary small" data-nut="weight-save">Save today's weight</button>
      </div>
      ${wRows}
      <p class="hint">Weigh in the morning, 1–2× a week. At −${T.deficit} kcal/day you'd lose about ${perWeek.toFixed(1)} kg a week: about ${(nutWeight() - perWeek * 4).toFixed(1)} kg by ${in4.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}. Targets update from your latest weight.</p>
    </section>

    <section class="panel">
      <h2>Your targets</h2>
      <div class="rows">
        <div class="row"><span class="k">Resting burn (BMR)</span><span class="v num">${kc(T.bmr)}</span></div>
        <div class="row"><span class="k">× ${T.P.activity_factor} desk / study day</span><span class="v num">${kc(T.base)}</span></div>
        <div class="row"><span class="k">+ exercise, weekly avg <span class="muted">(${T.gymDays} gym · ${T.runDays} runs)</span></span><span class="v num">+${kc(T.avgEx)}</span></div>
        <div class="row"><span class="k"><b>Maintenance</b></span><span class="v num"><b>${kc(T.maintenance)}</b></span></div>
        <div class="row"><span class="k">− deficit for fat loss</span><span class="v num">−${kc(T.deficit)}</span></div>
        <div class="row"><span class="k"><b>Eat per day</b></span><span class="v num"><b>${kc(T.kcal)} kcal</b></span></div>
      </div>
      <div class="tiles" style="margin-top:12px">
        <div class="tile"><div class="t-l">Protein</div><div class="t-v">${T.p} g</div><div class="t-l">${T.P.protein_g_per_kg} g/kg</div></div>
        <div class="tile"><div class="t-l">Carbs</div><div class="t-v">${T.c} g</div><div class="t-l">the rest</div></div>
        <div class="tile"><div class="t-l">Fat</div><div class="t-v">${T.f} g</div><div class="t-l">${Math.round(T.P.fat_pct * 100)}% of kcal</div></div>
      </div>
      <p class="hint">For ${T.P.sex}, ${T.P.age} y, ${T.P.height_cm} cm, ${T.w} kg (Mifflin-St Jeor). Food numbers are estimates (±15%): the weekly trend of your weight is the real check. If weight doesn't move for 2–3 weeks, lower the target by ~150 kcal. Change these in config.json on the PC.</p>
      ${unknown.length ? `<p class="hint">Not recognised in the Menu (add to foods.json): ${esc(unknown.join(', '))}</p>` : ''}
    </section>`;

  columnChart($('#chart-cal'), days, { height: 150, accentAll: true });
}

/* ============================================================ actions */
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-nut]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const act = b.dataset.nut;
  const meal = b.dataset.meal;
  const iso = b.dataset.date || localISO(new Date());
  const day = nutDay(iso);
  const save = () => { nutSaveDay(iso, day); render(); };

  switch (act) {
    case 'ate':
    case 'skip':
      if (day.meals[meal]?.s === act) delete day.meals[meal];
      else day.meals[meal] = { s: act };
      return save();
    case 'swap': {
      const cur = day.meals[meal]?.s === 'swap' ? day.meals[meal].items : [];
      return nutPicker(`What did you eat for ${meal}?`, cur, (items) => {
        const d = nutDay(iso);
        if (items.length) d.meals[meal] = { s: 'swap', items };
        else delete d.meals[meal];
        nutSaveDay(iso, d); render();
      });
    }
    case 'add':
      return nutPicker('Add food', [], (items) => {
        const d = nutDay(iso);
        d.extras.push(...items);
        nutSaveDay(iso, d); render();
      });
    case 'quick': {
      const f = nutFood(b.dataset.id);
      if (f) day.extras.push({ id: f.id, qty: f.default || 1 });
      return save();
    }
    case 'del':
      day.extras.splice(+b.dataset.i, 1);
      return save();
    case 'gym-done':
      day.gym = day.gym === 'done' ? undefined : 'done';
      return save();
    case 'gym-skip':
      day.gym = day.gym === 'skip' ? undefined : 'skip';
      return save();
    case 'run-save': {
      const km = parseFloat($('#run-km')?.value) || 0;
      const min = parseFloat($('#run-min')?.value) || 0;
      if (!km && !min) { $('#run-km')?.focus(); return; }
      day.run = { km: km || null, min: min || null };
      delete day.runSkip;
      return save();
    }
    case 'run-clear':
      delete day.run;
      return save();
    case 'run-skip':
      day.runSkip = !day.runSkip;
      return save();
    case 'weight-save': {
      const kg = parseFloat($('#wt-kg')?.value);
      if (!(kg > 30 && kg < 250)) { $('#wt-kg')?.focus(); return; }
      const ws = nutWeights().filter((w) => w.d !== iso);
      ws.push({ d: iso, kg: Math.round(kg * 10) / 10 });
      nutSaveWeights(ws);
      return render();
    }
    case 'weight-del':
      nutSaveWeights(nutWeights().filter((w) => w.d !== b.dataset.d));
      return render();
    default:
  }
});

/* ============================================================ food picker (bottom sheet) */
let NUT_PK = null;
function nutPicker(title, initial, onDone) {
  let el = document.getElementById('picker');
  if (!el) {
    el = document.createElement('div');
    el.id = 'picker';
    el.className = 'sheet';
    el.hidden = true;
    el.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" aria-labelledby="pk-title">
        <div class="sheet-head"><b id="pk-title"></b><button class="icon-btn" data-pk="close" aria-label="Close">✕</button></div>
        <input id="pk-search" type="search" placeholder="Search food… (roti, paneer, tea)" autocomplete="off">
        <div id="pk-chosen"></div>
        <div id="pk-list" class="pk-list"></div>
        <button class="primary" data-pk="done" id="pk-done">Done</button>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      if (e.target === el) return nutPickerClose();
      const t = e.target.closest('[data-pk]');
      if (!t) return;
      const id = t.dataset.id;
      const f = id && nutFood(id);
      // bowls/plates can be halves; cups, rotis, pieces go up by 1
      const step = f && /^(bowl|katori|plate|serving|100 g|handful|glass|thali)$/.test(f.unit) ? 0.5 : 1;
      if (t.dataset.pk === 'add') NUT_PK.chosen.set(id, (NUT_PK.chosen.get(id) || 0) + (NUT_PK.chosen.has(id) ? step : f.default || 1));
      else if (t.dataset.pk === 'plus') NUT_PK.chosen.set(id, NUT_PK.chosen.get(id) + step);
      else if (t.dataset.pk === 'minus') {
        const q = NUT_PK.chosen.get(id) - step;
        if (q > 0) NUT_PK.chosen.set(id, q); else NUT_PK.chosen.delete(id);
      } else if (t.dataset.pk === 'close') return nutPickerClose();
      else if (t.dataset.pk === 'done') {
        const items = [...NUT_PK.chosen].map(([fid, qty]) => ({ id: fid, qty }));
        const cb = NUT_PK.onDone;
        nutPickerClose();
        return cb(items);
      }
      nutPickerDraw();
    });
    el.querySelector('#pk-search').addEventListener('input', (e) => { NUT_PK.q = e.target.value.trim().toLowerCase(); nutPickerDraw(true); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.hidden) nutPickerClose(); });
  }
  NUT_PK = { chosen: new Map((initial || []).map((i) => [i.id, i.qty])), onDone, q: '' };
  el.querySelector('#pk-title').textContent = title;
  el.querySelector('#pk-search').value = '';
  el.hidden = false;
  document.body.classList.add('noscroll');
  nutPickerDraw();
}
function nutPickerClose() {
  const el = document.getElementById('picker');
  if (el) el.hidden = true;
  document.body.classList.remove('noscroll');
}
function nutPickerDraw(listOnly) {
  const q = NUT_PK.q;
  const foods = nutFoods().filter((f) => !q || f.name.toLowerCase().includes(q) || f.id.includes(q));
  const groups = [...new Set([...NUT_GROUP_ORDER, ...foods.map((f) => f.group)])];
  $('#pk-list').innerHTML = groups.map((g) => {
    const fs = foods.filter((f) => f.group === g);
    return fs.length ? `<div class="pk-group">${esc(g)}</div>${fs.map((f) => `<button class="pk-row" data-pk="add" data-id="${f.id}">
        <span>${esc(f.name)}</span><span class="muted num">1 ${esc(f.unit)} · ${kc(f.kcal)} kcal · ${Math.round(f.p)} g P</span></button>`).join('')}` : '';
  }).join('') || '<p class="hint">No match. Pick something close; estimates are approximate anyway.</p>';
  if (listOnly) return;
  const tot = nutItemsTotal([...NUT_PK.chosen].map(([id, qty]) => ({ id, qty })));
  $('#pk-chosen').innerHTML = NUT_PK.chosen.size ? `<div class="pk-chosen">${[...NUT_PK.chosen].map(([id, qty]) => {
    const f = nutFood(id);
    return `<div class="pk-ch"><span>${esc(f?.name || id)}</span>
        <span class="stepper"><button data-pk="minus" data-id="${id}" aria-label="Less">−</button><b class="num">${qtyText(qty)}</b><span class="muted">${esc(f?.unit || '')}</span><button data-pk="plus" data-id="${id}" aria-label="More">+</button></span></div>`;
  }).join('')}<div class="hint">Total ≈ ${kc(tot.kcal)} kcal · ${Math.round(tot.p)} g protein</div></div>` : '';
  $('#pk-done').textContent = NUT_PK.chosen.size ? `Save (${kc(tot.kcal)} kcal)` : 'Save (nothing)';
}
