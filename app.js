'use strict';

/* ============================================================ helpers */
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const MEALS = ['breakfast', 'lunch', 'dinner'];
const MEAL_ICON = { breakfast: '🍳', lunch: '🍛', snack: '🍎', dinner: '🌙' };

const $ = (s, el = document) => el.querySelector(s);
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const money = (v) => inr.format(Math.round(v || 0));
const compact = (v) => (v >= 10000 ? (v / 1000).toFixed(v % 1000 === 0 ? 0 : 1) + 'K' : new Intl.NumberFormat('en-IN').format(v));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const sum = (a) => a.reduce((x, y) => x + (y || 0), 0);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

function localISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dayKey = (d) => DAYS[(d.getDay() + 6) % 7];
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const monthName = (ym, opts = { month: 'long', year: 'numeric' }) => parseISO(ym + '-01').toLocaleDateString('en-IN', opts);

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : d + ' days ago';
}

function hash(s) { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

/* ============================================================ crypto */
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function deriveKey(pass, payload) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64(payload.salt), iterations: payload.iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
}
async function decrypt(payload, key) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(payload.iv) }, key, b64(payload.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}
async function loadSavedKey(payload) {
  const raw = store.get('buddy.key');
  if (!raw) return null;
  try {
    const k = JSON.parse(raw);
    if (k.salt !== payload.salt || k.iter !== payload.iter) return null;
    return await crypto.subtle.importKey('raw', b64(k.key), { name: 'AES-GCM' }, false, ['decrypt']);
  } catch { return null; }
}
async function saveKey(key, payload) {
  const raw = await crypto.subtle.exportKey('raw', key);
  store.set('buddy.key', JSON.stringify({ salt: payload.salt, iter: payload.iter, key: toB64(raw) }));
}
async function fetchPayload() {
  const r = await fetch('data.enc.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/* ============================================================ state */
let DATA = null;
let KEY = null;
let PAYLOAD = null;
const state = { tab: store.get('buddy.tab') || 'today', month: null, gymDay: null };

/* ============================================================ boot / lock */
async function boot() {
  if (!(window.crypto && crypto.subtle)) {
    return showLock('This page needs a secure (https) connection to decrypt your data.', false);
  }
  try {
    PAYLOAD = await fetchPayload();
  } catch {
    return showLock('Could not load data. Check your internet connection and reload.', false);
  }
  const key = await loadSavedKey(PAYLOAD);
  if (key) {
    try {
      DATA = await decrypt(PAYLOAD, key);
      KEY = key;
      return render();
    } catch { store.del('buddy.key'); }
  }
  showLock();
}

function showLock(msg, canUnlock = true) {
  $('#app').hidden = true;
  $('#lock').hidden = false;
  if (msg) $('#lock-msg').textContent = msg;
  for (const el of ['#pass', '#unlock', '#remember']) $(el).disabled = !canUnlock;
  if (canUnlock) setTimeout(() => $('#pass').focus(), 50);
}

$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#unlock');
  btn.disabled = true; btn.textContent = 'Unlocking…'; $('#lock-err').textContent = '';
  try {
    const key = await deriveKey($('#pass').value, PAYLOAD);
    DATA = await decrypt(PAYLOAD, key);
    KEY = key;
    if ($('#remember').checked) await saveKey(key, PAYLOAD);
    $('#pass').value = '';
    render();
  } catch {
    $('#lock-err').textContent = 'Wrong passcode. Try again.';
  } finally {
    btn.disabled = false; btn.textContent = 'Unlock';
  }
});

$('#logout').addEventListener('click', () => {
  store.del('buddy.key'); KEY = null; DATA = null;
  showLock('Enter your passcode to unlock your menu and expenses.');
});

$('#refresh').addEventListener('click', refresh);
async function refresh() {
  const btn = $('#refresh');
  btn.classList.add('spin');
  try {
    let p;
    try { p = await fetchPayload(); } catch { $('#updated').textContent = 'Offline — showing saved data'; return; }
    try {
      if (p.salt !== PAYLOAD.salt || p.iter !== PAYLOAD.iter) throw new Error('kdf changed');
      DATA = await decrypt(p, KEY);
      PAYLOAD = p;
      render();
    } catch {
      PAYLOAD = p; KEY = null; store.del('buddy.key');
      showLock('Your passcode was changed. Enter the new one.');
    }
  } finally {
    btn.classList.remove('spin');
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && KEY) refresh(); });

for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab; store.set('buddy.tab', state.tab);
    render(); window.scrollTo(0, 0);
  });
}

/* ============================================================ render */
function render() {
  $('#lock').hidden = true;
  $('#app').hidden = false;
  hideTip();
  $('#updated').textContent = DATA.sheet_saved_at ? 'Sheet saved ' + ago(DATA.sheet_saved_at) : '';
  if (!state.month || !DATA.months.some((m) => m.month === state.month)) {
    // Default to the current month; skip sheets set up in advance for future months
    const cur = localISO(new Date()).slice(0, 7);
    state.month = (DATA.months.find((m) => m.month <= cur) || DATA.months[0])?.month;
  }
  const views = { today: renderToday, week: renderWeek, food: renderFood, money: renderMoney, gym: renderGym };
  if (!views[state.tab]) state.tab = 'today';
  for (const t of Object.keys(views)) {
    $('#view-' + t).hidden = t !== state.tab;
    document.querySelector(`.tabs [data-tab="${t}"]`).setAttribute('aria-current', t === state.tab ? 'page' : 'false');
  }
  views[state.tab]();
  prefetchGymImages();
}

function mealsOf() { return DATA.menu?.meals || MEALS; }
function menuFor(date) { return DATA.menu?.week?.[dayKey(date)] || {}; }
function routineFor(date) { return DATA.menu?.routine?.[dayKey(date)] || []; }
function iconFor(section) { return MEAL_ICON[section] || '🍽️'; }

const SKIP_WORDS = ['nothing', 'skip', 'none', 'fast', 'no'];
// "panner tika" + "(no oil cooked)" -> "panner tika (no oil cooked)"
const joinMeal = (items) => items.join(', ').replace(/, \(/g, ' (');
const isSkip = (items) => items.length === 1 && SKIP_WORDS.includes(items[0].trim().toLowerCase());

// Parts of the day, in order. null = no time given.
const WHEN = [
  ['early morning', 'Early morning', '🌅'], ['morning', 'Morning', '☀️'], ['afternoon', 'Afternoon', '🌤️'],
  ['evening', 'Evening', '🌆'], ['night', 'Night', '🌙'], ['late night', 'Late night', '🌌'], [null, 'Any time', '🗓️'],
];
function currentPeriod(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';
}
function activityIcon(it) {
  if (it.rest) return '😴';
  const s = `${it.label} ${it.what}`.toLowerCase();
  if (/creatine|cearuin|supplement|vitamin|tablet|medicine|omega/.test(s)) return '💊';
  if (/study|read|learn|class|revis/.test(s)) return '📚';
  const w = it.what.toLowerCase();
  if (/gym|weight|lift/.test(w)) return '🏋️';
  if (/run|walk|jog|cycle|swim|yoga|workout|exercise/.test(s)) return '🏃';
  return '📝';
}
const activityName = (it) => (it.rest ? 'Rest day' : cap(it.what));
function studyHours(items) {
  return sum(items.filter((it) => /study|read|learn/i.test(it.label) && !it.rest)
    .map((it) => parseFloat((it.detail || '').match(/[\d.]+/)?.[0] || 0)));
}
const fmtHours = (h) => `${Number.isInteger(h) ? h : h.toFixed(1)} hr`;

function groupByWhen(items) {
  return WHEN.map(([key, name, icon]) => ({ key, name, icon, items: items.filter((it) => (it.when || null) === key) }))
    .filter((g) => g.items.length);
}

/* Compact rows for one day: meals, then routine grouped by part of day */
function dayRows(date) {
  const menu = menuFor(date);
  const meals = mealsOf().map((s) => {
    const items = menu[s] || [];
    const v = !items.length ? '—' : isSkip(items) ? '<span class="muted">Skip</span>' : esc(cap(joinMeal(items)));
    const est = DATA.nutrition?.plan?.[dayKey(date)]?.[s];
    const kcal = est && !est.skip && est.kcal ? ` <span class="muted num">· ${kc(est.kcal)}</span>` : '';
    return `<div class="row"><span class="k">${esc(cap(s))}</span><span class="v">${v}${kcal}</span></div>`;
  }).join('');
  const groups = groupByWhen(routineFor(date));
  const routine = groups.map((g) => `<div class="row"><span class="k">${g.name}</span><span class="v">${g.items.map((it) =>
    `${activityIcon(it)} ${esc(activityName(it))}${it.detail ? ` <span class="muted">${esc(it.detail)}</span>` : ''}`).join('<br>')}</span></div>`).join('');
  const wo = workoutFor(date);
  const gym = wo ? `<div class="row"><span class="k">Workout</span><span class="v">🏋️ Day ${esc(wo.key)} · ${esc(wo.title)}</span></div>` : '';
  return `<div class="rows">${meals}</div>${routine || gym ? `<div class="rows routine-rows">${gym}${routine}</div>` : ''}`;
}
function ideaFor(iso, section) {
  // A different idea for each meal, changing every day
  const o = DATA.menu?.options || [];
  const i = MEALS.indexOf(section);
  if (i < 0 || !o.length) return null;
  const start = hash(iso) % o.length;
  const stride = Math.max(1, Math.floor(o.length / 3));
  return o[(start + i * stride) % o.length];
}
function monthEntry(ym) { return DATA.months.find((m) => m.month === ym); }
function dayEntry(iso) { return monthEntry(iso.slice(0, 7))?.days.find((d) => d.date === iso); }

/* ---------------- Today ---------------- */
function renderToday() {
  const now = new Date();
  const iso = localISO(now);
  const menu = menuFor(now);
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);

  const cards = mealsOf().map((s) => {
    const items = menu[s] || [];
    const idea = !items.length ? ideaFor(iso, s) : null;
    let body;
    if (isSkip(items)) body = '<div class="val none">Skipping</div>';
    else if (items.length) body = `<div class="val">${esc(cap(joinMeal(items)))}</div>`;
    else body = `<div class="val none">Not planned</div>${idea ? `<div class="idea">Idea: <b>${esc(cap(idea))}</b></div>` : ''}`;
    return `<div class="card">
      <div class="ico" aria-hidden="true">${iconFor(s)}</div>
      <div><div class="lbl">${esc(s)}</div>${body}${mealCardMeta(now, s)}</div>
    </div>`;
  }).join('');

  // Routine timeline (gym, study, ...) grouped by part of the day
  const routine = routineFor(now);
  const period = currentPeriod(now);
  const hrs = studyHours(routine);
  const routinePanel = routine.length ? `<section class="panel">
      <div class="panel-head"><h2>Today's routine</h2>${hrs ? `<span class="hint">📚 ${fmtHours(hrs)} study</span>` : ''}</div>
      <div class="tl">${groupByWhen(routine).map((g) => `
        <div class="tl-group ${g.key === period ? 'now' : ''}">
          <div class="tl-when"><span aria-hidden="true">${g.icon}</span> ${g.name}${g.key === period ? ' <span class="badge">Now</span>' : ''}</div>
          ${g.items.map((it) => `<div class="tl-item ${it.rest ? 'rest' : ''}">
              <span class="tl-ico" aria-hidden="true">${activityIcon(it)}</span>
              <span class="tl-what">${esc(activityName(it))}</span>
              ${it.detail ? `<span class="tl-detail">${esc(it.detail)}</span>` : ''}
            </div>`).join('')}
        </div>`).join('')}
      </div>
    </section>` : '';

  // Spent today
  const de = dayEntry(iso);
  let todaySpend = '';
  if (de) {
    const mealRows = MEALS.filter((m) => de[m] != null).map((m) => `<div class="row"><span class="k">${cap(m)}</span><span class="v num">${money(de[m])}</span></div>`).join('');
    const extraRows = (monthEntry(iso.slice(0, 7))?.extras || []).filter((x) => x.date === iso)
      .map((x) => `<div class="row"><span class="k">${esc(cap(x.reason || x.category))}</span><span class="v num">${money(x.amount)}</span></div>`).join('');
    if (mealRows || extraRows || de.note) {
      todaySpend = `<section class="panel"><h2>Spent today</h2><div class="rows">${mealRows}${extraRows}${de.note ? `<div class="muted">${esc(de.note)}</div>` : ''}</div></section>`;
    }
  }

  // Month so far
  const cur = monthEntry(iso.slice(0, 7));
  const m = cur || DATA.months[0];
  const monthTile = m ? `<section class="panel month-tile" id="go-money" role="button" tabindex="0">
      <div class="label">${cur ? 'Spent in ' + monthName(m.month, { month: 'long' }) + ' so far' : 'Latest month · ' + monthName(m.month)}</div>
      <div class="value">${money(m.grand_total)}</div>
      <div class="hint">Food ${money(m.food_total)} · Extras ${money(m.extra_total)} · Bills ${money(m.fixed_total)} &nbsp;›</div>
    </section>` : '';

  $('#view-today').innerHTML = `
    <h1>${now.toLocaleDateString('en-IN', { weekday: 'long' })}</h1>
    <p class="sub">${now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
    <div class="cards">${cards}</div>
    ${calorieCard(now)}
    ${streakCard(now)}
    ${routinePanel}
    ${todayWorkoutPanel(now)}
    ${todaySpend}
    ${monthTile}
    <section class="panel"><h2>Tomorrow · ${tomorrow.toLocaleDateString('en-IN', { weekday: 'long' })}</h2>${dayRows(tomorrow)}</section>`;

  const goGym = $('#go-gym');
  if (goGym) {
    const open = () => { state.tab = 'gym'; state.gymDay = workoutFor(now).key; store.set('buddy.tab', 'gym'); render(); window.scrollTo(0, 0); };
    goGym.addEventListener('click', open);
    goGym.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }

  const goFood = $('#go-food');
  if (goFood) {
    const open = () => { state.tab = 'food'; store.set('buddy.tab', 'food'); render(); window.scrollTo(0, 0); };
    goFood.addEventListener('click', open);
    goFood.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }

  const go = $('#go-money');
  if (go) {
    const open = () => { state.tab = 'money'; state.month = m.month; store.set('buddy.tab', 'money'); render(); window.scrollTo(0, 0); };
    go.addEventListener('click', open);
    go.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  }
}

/* ---------------- Week ---------------- */
function renderWeek() {
  // Show the week starting today, so the next 7 days read top to bottom
  const now = new Date();
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(now); d.setDate(now.getDate() + i); return d; }).map((date, i) => {
    const hrs = studyHours(routineFor(date));
    return `<section class="panel day ${i === 0 ? 'today' : ''}">
      <div class="day-head"><span class="day-name">${date.toLocaleDateString('en-IN', { weekday: 'long' })}
        <span class="muted day-date">${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></span>
        ${i === 0 ? '<span class="badge">Today</span>' : hrs ? `<span class="hint">📚 ${fmtHours(hrs)}</span>` : ''}</div>
      ${dayRows(date)}
    </section>`;
  }).join('');
  const opts = DATA.menu?.options || [];
  $('#view-week').innerHTML = `
    <h1>Next 7 days</h1>
    <p class="sub">Meals and routine from the Menu sheet</p>
    ${days}
    ${opts.length ? `<section class="panel"><h2>Meal ideas</h2><div class="chips">${opts.map((o) => `<span class="chip">${esc(cap(o))}</span>`).join('')}</div></section>` : ''}`;
}

/* ---------------- Money ---------------- */
function renderMoney() {
  const m = monthEntry(state.month);
  if (!m) { $('#view-money').innerHTML = '<p class="empty">No expense data found.</p>'; return; }

  const options = DATA.months.map((x) => `<option value="${x.month}" ${x.month === m.month ? 'selected' : ''}>${monthName(x.month)}</option>`).join('');

  // Split of the month total
  const parts = [
    { name: 'Food', v: m.food_total, c: 'var(--s1)' },
    { name: 'Extras', v: m.extra_total, c: 'var(--s2)' },
    { name: 'Bills', v: m.fixed_total, c: 'var(--s3)' },
  ];
  const tot = sum(parts.map((p) => p.v)) || 1;
  const seg = parts.filter((p) => p.v > 0).map((p) => {
    const share = p.v / tot;
    return `<div style="flex:${share} 1 0;background:${p.c}" title="${p.name}: ${money(p.v)} (${Math.round(share * 100)}%)" aria-label="${p.name} ${money(p.v)}, ${Math.round(share * 100)} percent">${share >= 0.14 ? Math.round(share * 100) + '%' : ''}</div>`;
  }).join('');
  const legend = parts.map((p) => `<span><i class="sw" style="background:${p.c}"></i>${p.name} <span class="amt num">${money(p.v)}</span></span>`).join('');

  // Categories
  const cats = Object.entries(m.extra_by_category || {});
  const maxCat = Math.max(1, ...cats.map(([, v]) => v));
  const catBars = cats.length
    ? `<div class="bars">${cats.map(([k, v]) => `<div class="bar-row"><span class="bar-name">${esc(k)}</span>
        <span class="bar-track"><span class="bar" style="width:calc((100% - 76px) * ${(v / maxCat).toFixed(4)})"></span><span class="bar-val">${money(v)}</span></span></div>`).join('')}</div>`
    : '<p class="empty">No extra spending recorded.</p>';

  // Fixed bills
  const fixed = Object.entries(m.fixed || {});
  const fixedRows = fixed.length
    ? `<div class="rows">${fixed.map(([k, v]) => `<div class="row"><span class="k">${esc(k)}</span><span class="v num">${money(v)}</span></div>`).join('')}</div>`
    : '<p class="empty">No bills in this sheet.</p>';

  // Extras table
  const extras = [...(m.extras || [])].sort((a, b) => b.date.localeCompare(a.date));
  const table = extras.length
    ? `<table><thead><tr><th>Date</th><th>What</th><th class="amt">Amount</th></tr></thead><tbody>
        ${extras.map((x) => `<tr><td class="d">${parseISO(x.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</td>
          <td><span class="what">${esc(cap(x.reason || '—'))}</span>${(x.reason || '').trim().toLowerCase() === x.category.toLowerCase() ? '' : `<span class="cat">${esc(x.category)}</span>`}</td>
          <td class="amt">${money(x.amount)}</td></tr>`).join('')}
      </tbody></table>`
    : '<p class="empty">Nothing here yet.</p>';

  $('#view-money').innerHTML = `
    <select class="month-pick" id="month-pick" aria-label="Month">${options}</select>
    <section class="panel">
      <div class="hero-label">${monthName(m.month)} total</div>
      <div class="hero">${money(m.grand_total)}</div>
      <div class="seg" role="img" aria-label="Split of total">${seg}</div>
      <div class="legend">${legend}</div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Food by meal</h2><span class="hint num">${money(m.food_total)}</span></div>
      <div class="tiles">${MEALS.map((k) => `<div class="tile"><div class="t-l">${cap(k)}</div><div class="t-v">${money(m.food[k])}</div></div>`).join('')}</div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Food spend per day</h2><span class="hint">Tap a bar</span></div>
      <div class="chart" id="chart-daily"></div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Extra spending by category</h2><span class="hint num">${money(m.extra_total)}</span></div>
      ${catBars}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Bills</h2><span class="hint num">${money(m.fixed_total)}</span></div>
      ${fixedRows}
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Monthly total</h2><span class="hint">Tap a bar to open that month</span></div>
      <div class="chart" id="chart-trend"></div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>All extra expenses</h2><span class="hint">${extras.length} items</span></div>
      ${table}
    </section>`;

  $('#month-pick').addEventListener('change', (e) => { state.month = e.target.value; render(); });
  drawMoneyCharts(m);
}

function drawMoneyCharts(m) {
  // Daily food spend: one bar per calendar day
  const [y, mo] = m.month.split('-').map(Number);
  const nDays = new Date(y, mo, 0).getDate();
  const byDate = Object.fromEntries(m.days.map((d) => [d.date, d]));
  const todayIso = localISO(new Date());
  const daily = [];
  for (let i = 1; i <= nDays; i++) {
    const iso = `${m.month}-${String(i).padStart(2, '0')}`;
    const d = byDate[iso];
    const hasNum = d && MEALS.some((k) => typeof d[k] === 'number');
    const v = hasNum ? sum(MEALS.map((k) => d[k])) : null;
    const dateLabel = parseISO(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
    const tip = hasNum
      ? `<b>${dateLabel}</b><div class="tr"><span>Total</span><span class="num">${money(v)}</span></div>` +
        MEALS.map((k) => `<div class="tr"><span>${cap(k)}</span><span class="num">${d[k] != null ? money(d[k]) : '—'}</span></div>`).join('') +
        (d.note ? `<div>${esc(d.note)}</div>` : '')
      : `<b>${dateLabel}</b><div>${d?.note ? esc(d.note) : 'No entry'}</div>`;
    daily.push({ label: String(i), value: v, tip, on: iso === todayIso });
  }
  columnChart($('#chart-daily'), daily, { height: 170, accentAll: true });

  // Monthly totals: every month between the first and last sheet (gaps shown as empty)
  const keys = DATA.months.map((x) => x.month).sort();
  const pts = [];
  if (keys.length) {
    let [cy, cm] = keys[0].split('-').map(Number);
    const [ly, lm] = keys[keys.length - 1].split('-').map(Number);
    while (cy < ly || (cy === ly && cm <= lm)) {
      const ym = `${cy}-${String(cm).padStart(2, '0')}`;
      const e = monthEntry(ym);
      const short = parseISO(ym + '-01').toLocaleDateString('en-IN', { month: 'short' });
      pts.push({
        key: ym,
        label: cm === 1 || pts.length === 0 ? `${short} ’${String(cy).slice(2)}` : short,
        value: e ? e.grand_total : null,
        on: ym === m.month,
        tip: e
          ? `<b>${monthName(ym)}</b><div class="tr"><span>Total</span><span class="num">${money(e.grand_total)}</span></div>
             <div class="tr"><span>Food</span><span class="num">${money(e.food_total)}</span></div>
             <div class="tr"><span>Extras</span><span class="num">${money(e.extra_total)}</span></div>
             <div class="tr"><span>Bills</span><span class="num">${money(e.fixed_total)}</span></div>`
          : `<b>${monthName(ym)}</b><div>No sheet for this month</div>`,
      });
      cm++; if (cm > 12) { cm = 1; cy++; }
    }
  }
  columnChart($('#chart-trend'), pts, {
    height: 170,
    onSelect: (p) => { if (p.value != null) { state.month = p.key; render(); } },
  });
}

/* ---------------- Gym ---------------- */
const WO = window.WORKOUT || null;
const exImg = (id, n) => `ex/${encodeURIComponent(id)}-${n}.jpg`;

// Gym days come from the Menu sheet: any day whose gym/run row says "gym" (e.g. "gym", "Gym + run").
// Sessions A, B, C are handed out in order over those days (Mon→Sun), so moving gym days in the
// sheet moves the workouts with them. The plan's built-in schedule is only used if the sheet has none.
function gymSchedule() {
  const keys = (WO?.days || []).map((d) => d.key);
  const days = DAYS.filter((d) => (DATA?.menu?.routine?.[d] || []).some((it) => !it.rest && /gym|weight|lift/i.test(it.what || '')));
  if (!days.length || !keys.length) return WO?.schedule || {};
  return Object.fromEntries(days.map((d, i) => [d, keys[i % keys.length]]));
}

// "Do this workout today": a one-day swap that ends at midnight
function todaySwap() {
  try {
    const sw = JSON.parse(store.get('buddy.gym.swap') || 'null');
    return sw && sw.date === localISO(new Date()) ? sw.day : null;
  } catch { return null; }
}
function setTodaySwap(key) {
  if (key) store.set('buddy.gym.swap', JSON.stringify({ date: localISO(new Date()), day: key }));
  else store.del('buddy.gym.swap');
}
function workoutFor(date) {
  const swap = localISO(date) === localISO(new Date()) ? todaySwap() : null;
  const k = swap || gymSchedule()[dayKey(date)];
  return k ? WO.days.find((d) => d.key === k) : null;
}
function openGym(key) {
  state.tab = 'gym'; state.gymDay = key; store.set('buddy.tab', 'gym'); render(); window.scrollTo(0, 0);
}
function nextWorkout(from = new Date()) {
  for (let i = 0; i < 7; i++) {
    const d = new Date(from); d.setDate(from.getDate() + i);
    const w = workoutFor(d);
    if (w) return { date: d, day: w, inDays: i };
  }
  return null;
}
const weekdayOf = (key) => cap(Object.entries(gymSchedule()).find(([, k]) => k === key)?.[0] || '');
const totalSets = (day) => sum(day.exercises.map((e) => +e.sets || 0));
const restLabel = (s) => (s >= 60 ? `${+(s / 60).toFixed(1)} min` : `${s} s`);

// Ticked sets for today's session only. A new day starts clean.
function gymLog(dayKeyName) {
  const iso = localISO(new Date());
  let log = null;
  try { log = JSON.parse(store.get('buddy.gym') || 'null'); } catch { /* ignore */ }
  if (!log || log.date !== iso || log.day !== dayKeyName) log = { date: iso, day: dayKeyName, done: {} };
  return log;
}
const saveGymLog = (log) => store.set('buddy.gym', JSON.stringify(log));

function todayWorkoutPanel(now) {
  const wo = workoutFor(now);
  if (!wo) {
    const nx = nextWorkout(now);
    return nx ? `<section class="panel">
        <div class="hint">No gym today · next workout</div>
        <div class="tl-what">🏋️ ${nx.date.toLocaleDateString('en-IN', { weekday: 'long' })} · Day ${esc(nx.day.key)}</div>
        <div class="hint">${esc(nx.day.title)}</div>
        <div class="btn-row">
          <button class="primary small" data-gym-today="${esc(nx.day.key)}">Do Day ${esc(nx.day.key)} today</button>
          <button class="ghost small" data-gym-open="${esc(nx.day.key)}">See exercises ›</button>
        </div>
      </section>` : '';
  }
  const log = gymLog(wo.key);
  const done = sum(Object.values(log.done).map((a) => a.filter(Boolean).length));
  const all = totalSets(wo);
  return `<section class="panel month-tile" id="go-gym" role="button" tabindex="0">
      <div class="panel-head"><h2>🏋️ Today's workout · Day ${esc(wo.key)}</h2><span class="hint">${wo.duration_min ? `~${wo.duration_min} min` : ''}</span></div>
      <div class="tl-what">${esc(wo.title)}</div>
      <ol class="wo-list">${wo.exercises.map((e) => `<li>${esc(e.name)} <span class="muted">${esc(e.sets)}×${esc(e.reps)}</span></li>`).join('')}</ol>
      <div class="meter" role="img" aria-label="${done} of ${all} sets done"><div style="width:${all ? (done / all) * 100 : 0}%"></div></div>
      <div class="hint" style="margin-top:6px">${done ? `${done} of ${all} sets done` : `${all} sets`} · Open workout ›</div>
    </section>`;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest?.('[data-gym-today], [data-gym-open], [data-gym-undo]');
  if (!t) return;
  if (t.dataset.gymToday) { setTodaySwap(t.dataset.gymToday); openGym(t.dataset.gymToday); }
  else if (t.dataset.gymOpen) openGym(t.dataset.gymOpen);
  else { setTodaySwap(null); openGym(null); }
});

function renderGym() {
  const el = $('#view-gym');
  if (!WO) { el.innerHTML = '<p class="empty">No workout plan found (workout.js is missing).</p>'; return; }
  const now = new Date();
  const todayWo = workoutFor(now);
  const nx = nextWorkout(now);
  if (state.gymDay === 'ALL') return renderGymAll(el, todayWo);
  const day = WO.days.find((d) => d.key === state.gymDay) || todayWo || nx?.day || WO.days[0];
  state.gymDay = day.key;
  const isToday = todayWo?.key === day.key;
  const log = gymLog(day.key);

  const pick = dayPicker(day.key, todayWo);
  const swapped = isToday && todaySwap() === day.key && gymSchedule()[dayKey(now)] !== day.key;
  const planned = gymSchedule()[dayKey(now)];
  const todayBtn = isToday
    ? (swapped ? `<div class="btn-row"><span class="hint">Moved to today.</span><button class="ghost small" data-gym-undo="1">Undo</button></div>` : '')
    : `<div class="btn-row"><button class="primary small" data-gym-today="${esc(day.key)}">Do Day ${esc(day.key)} today${planned ? ' instead' : ''}</button>
        <span class="hint">to tick off sets</span></div>`;

  const muscles = [...new Set(day.exercises.flatMap((e) => e.primary || []))];
  const all = totalSets(day);
  const done = sum(Object.values(log.done).map((a) => a.filter(Boolean).length));

  const cards = day.exercises.map((e, i) => {
    const ticks = log.done[i] || [];
    const n = +e.sets || 0;
    const finished = isToday && n > 0 && ticks.filter(Boolean).length >= n;
    const sets = Array.from({ length: n }, (_, j) => `<button class="set" data-ex="${i}" data-set="${j}" aria-pressed="${!!ticks[j]}" aria-label="Set ${j + 1}">${j + 1}</button>`).join('');
    const alt = e.alternative?.name ? `<div class="ex-sec">Easier option</div>
        <div class="alt">${e.alternative.db_id ? `<img src="${exImg(e.alternative.db_id, 0)}" alt="" loading="lazy">` : ''}<span>${esc(e.alternative.name)}</span></div>` : '';
    return `<section class="panel ex ${finished ? 'done' : ''}" id="ex-${esc(day.key)}-${i}">
      ${e.db_id ? `<div class="ex-pics">
        <figure><img src="${exImg(e.db_id, 0)}" alt="${esc(e.name)}: start position" loading="lazy"><figcaption>Start</figcaption></figure>
        <figure><img src="${exImg(e.db_id, 1)}" alt="${esc(e.name)}: end position" loading="lazy"><figcaption>Finish</figcaption></figure>
      </div>` : ''}
      <div class="ex-body">
        <div class="ex-title"><span class="ex-num">${i + 1}</span><span class="ex-name">${esc(e.name)}</span></div>
        ${e.why ? `<p class="ex-why">${esc(e.why)}</p>` : ''}
        <div class="ex-stats">
          <div class="tile"><div class="t-l">Sets × reps</div><div class="t-v num">${esc(e.sets)} × ${esc(e.reps)}</div></div>
          <div class="tile"><div class="t-l">Rest</div><div class="t-v num">${e.rest_sec ? restLabel(e.rest_sec) : '—'}</div></div>
          <div class="tile"><div class="t-l">Effort</div><div class="t-v">${esc(e.effort || '—')}</div></div>
        </div>
        <div class="ex-sec">Muscles worked</div>
        <div class="chips">${(e.primary || []).map((m) => `<span class="chip pri">${esc(cap(m))}</span>`).join('')}${(e.secondary || []).map((m) => `<span class="chip">${esc(cap(m))}</span>`).join('')}</div>
        ${isToday && n ? `<div class="ex-sec">Tap each set when you finish it</div><div class="sets">${sets}</div>` : ''}
        <details class="more">
          <summary>Perfect form</summary>
          <ol>${(e.cues || []).map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
          ${(e.mistakes || []).length ? `<div class="ex-sec">Avoid</div><ul>${e.mistakes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
          ${alt}
        </details>
      </div>
    </section>`;
  }).join('');

  const P = WO.program || {};
  const vol = Object.entries(P.weekly_volume || {});
  const maxVol = Math.max(1, ...vol.map(([, v]) => v));
  const volBars = vol.length ? `<section class="panel"><div class="panel-head"><h2>Hard sets per week</h2><span class="hint">all 3 days</span></div>
      <div class="bars">${vol.map(([k, v]) => `<div class="bar-row"><span class="bar-name">${esc(cap(k))}</span>
        <span class="bar-track"><span class="bar" style="width:calc((100% - 60px) * ${(v / maxVol).toFixed(4)})"></span><span class="bar-val">${esc(v)}</span></span></div>`).join('')}</div></section>` : '';

  el.innerHTML = `
    <h1>Gym</h1>
    <p class="sub">${esc((P.name || '').split(':')[0] || 'Workout plan')} · ${esc(Object.keys(gymSchedule()).map((d) => cap(d).slice(0, 3)).join(' · '))}</p>
    ${pick}
    <section class="panel">
      <div class="panel-head"><h2>Day ${esc(day.key)} · ${esc(day.title)}</h2>
        <span class="badge">${isToday ? 'Today' : nx?.day.key === day.key && nx.inDays ? (nx.inDays === 1 ? 'Tomorrow' : 'Next') : esc(weekdayOf(day.key))}</span></div>
      ${day.focus ? `<p class="muted" style="margin:0 0 10px">${esc(day.focus)}</p>` : ''}
      <div class="tiles">
        <div class="tile"><div class="t-l">Time</div><div class="t-v num">${day.duration_min ? `~${day.duration_min} min` : '—'}</div></div>
        <div class="tile"><div class="t-l">Exercises</div><div class="t-v num">${day.exercises.length}</div></div>
        <div class="tile"><div class="t-l">Sets</div><div class="t-v num">${isToday ? `${done}/${all}` : all}</div></div>
      </div>
      ${isToday ? `<div class="meter" role="img" aria-label="${done} of ${all} sets done"><div style="width:${all ? (done / all) * 100 : 0}%"></div></div>` : ''}
      <p class="hint" style="margin:10px 0 0">RIR = reps in reserve. RIR 2 means stop when you could still do 2 more clean reps.</p>
      <div class="ex-sec">Main muscles</div>
      <div class="chips">${muscles.map((m) => `<span class="chip pri">${esc(cap(m))}</span>`).join('')}</div>
      ${todayBtn}
    </section>
    ${(P.warmup || []).length ? `<section class="panel"><details class="more" style="border:0;margin:0;padding:0" open>
      <summary>Warm-up first (5–8 min)</summary><ol>${P.warmup.map((w) => `<li>${esc(w)}</li>`).join('')}</ol></details></section>` : ''}
    ${cards}
    ${P.goal ? `<section class="panel"><h2>The goal</h2><p style="margin:0">${esc(P.goal)}</p></section>` : ''}
    ${P.progression ? `<section class="panel"><h2>How to progress</h2><p style="margin:0">${esc(P.progression)}</p></section>` : ''}
    ${P.nutrition_note ? `<section class="panel"><h2>Food and fat loss</h2><p style="margin:0">${esc(P.nutrition_note)}</p></section>` : ''}
    ${volBars}
    ${(P.sources || []).length ? `<section class="panel src"><h2>Based on</h2><ul class="wo-list">${P.sources.map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a></li>`).join('')}</ul>
      <p class="hint" style="margin:8px 0 0">Exercise photos: free-exercise-db (public domain).</p></section>` : ''}`;

  bindDayPicker(el);
  el.querySelectorAll('.set').forEach((b) => b.addEventListener('click', () => {
    const lg = gymLog(day.key);
    const i = +b.dataset.ex, j = +b.dataset.set;
    (lg.done[i] ||= [])[j] = !lg.done[i][j];
    saveGymLog(lg);
    const y = window.scrollY;
    render(); window.scrollTo(0, y);
  }));
}

function dayPicker(current, todayWo) {
  return `<div class="day-pick" role="group" aria-label="Workout day">${WO.days.map((d) => {
    const today = todayWo?.key === d.key;
    return `<button data-day="${esc(d.key)}" aria-pressed="${d.key === current}" class="${today ? 'is-today' : ''}"
        aria-label="Day ${esc(d.key)}, ${today ? 'today' : esc(weekdayOf(d.key))}">
      <span class="dk">Day ${esc(d.key)}</span><span class="dd">${today ? 'Today' : esc(weekdayOf(d.key).slice(0, 3)) || '—'}</span>
    </button>`;
  }).join('')}
    <button data-day="ALL" aria-pressed="${current === 'ALL'}" aria-label="All exercises"><span class="dk">All</span><span class="dd">Exercises</span></button></div>`;
}
function bindDayPicker(el) {
  el.querySelectorAll('.day-pick button').forEach((b) => b.addEventListener('click', () => { state.gymDay = b.dataset.day; render(); }));
}

// Every exercise of every day on one screen. Tap one to open its full card.
function renderGymAll(el, todayWo) {
  const sched = Object.entries(gymSchedule());
  el.innerHTML = `
    <h1>All exercises</h1>
    <p class="sub">${sched.map(([wd, k]) => `${cap(wd)}: Day ${esc(k)}`).join(' · ')}</p>
    ${dayPicker('ALL', todayWo)}
    ${WO.days.map((d) => `<section class="panel">
      <div class="panel-head"><h2>Day ${esc(d.key)} · ${esc(d.title)}</h2>
        <span class="badge">${todayWo?.key === d.key ? 'Today' : esc(weekdayOf(d.key))}</span></div>
      <div class="ex-rows">${d.exercises.map((e, i) => `<button class="ex-row" data-go="${esc(d.key)}-${i}">
          ${e.db_id ? `<img src="${exImg(e.db_id, 0)}" alt="" loading="lazy">` : '<span></span>'}
          <span><span class="ex-row-name">${esc(e.name)}</span>
            <span class="hint">${esc(e.sets)} × ${esc(e.reps)} · ${esc((e.primary || []).map(cap).join(', '))}</span></span>
          <span class="muted" aria-hidden="true">›</span>
        </button>`).join('')}</div>
      <div class="hint" style="margin-top:8px">${d.exercises.length} exercises · ${totalSets(d)} sets · ~${esc(d.duration_min || 65)} min</div>
    </section>`).join('')}`;
  bindDayPicker(el);
  el.querySelectorAll('.ex-row').forEach((b) => b.addEventListener('click', () => {
    const [k] = b.dataset.go.split('-');
    state.gymDay = k; render();
    const card = document.getElementById('ex-' + b.dataset.go);
    if (card) {
      card.scrollIntoView({ block: 'start' }); window.scrollBy(0, -64);
      card.querySelector('details')?.setAttribute('open', '');
    }
  }));
}

// Download every exercise photo once, so the Gym tab works with no signal at the gym
let gymPrefetched = false;
function prefetchGymImages() {
  if (gymPrefetched || !WO || !navigator.serviceWorker?.controller) return;
  gymPrefetched = true;
  const urls = new Set(WO.days.flatMap((d) => d.exercises.flatMap((e) => [
    e.db_id && exImg(e.db_id, 0), e.db_id && exImg(e.db_id, 1), e.alternative?.db_id && exImg(e.alternative.db_id, 0),
  ])).filter(Boolean));
  const list = [...urls];
  const go = () => list.forEach((u, i) => setTimeout(() => fetch(u).catch(() => {}), i * 60));
  (window.requestIdleCallback || ((f) => setTimeout(f, 2000)))(go);
}

/* ============================================================ column chart (SVG) */
function niceStep(x) {
  if (x <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const n = x / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
function colPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h}Z`;
}

function columnChart(el, pts, opts) {
  el._chart = { pts, opts };
  const W = Math.max(240, el.clientWidth);
  const H = opts.height || 160;
  const padL = 40, padR = 4, padT = 20, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const n = pts.length || 1;
  const slot = plotW / n;
  let bw = Math.min(24, slot * 0.68);
  if (slot - bw < 2) bw = Math.max(1, slot - 2);

  const maxV = Math.max(0, ...pts.map((p) => p.value || 0));
  const step = niceStep((maxV || 1) / 3);
  const top = Math.max(step, Math.ceil(maxV / step) * step);
  const yOf = (v) => padT + plotH - (v / top) * plotH;

  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Column chart">`;
  for (let t = 0; t <= top + 1e-9; t += step) {
    const y = yOf(t);
    svg += `<line class="${t === 0 ? 'base' : 'grid'}" x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}"/>`;
    svg += `<text x="${padL - 6}" y="${y + 3.5}" text-anchor="end" class="num">${compact(t)}</text>`;
  }

  const labelEvery = Math.max(1, Math.ceil((pts.some((p) => p.label.length > 3) ? 44 : 22) / slot));
  const anyOn = pts.some((p) => p.on);
  let maxIdx = -1;
  pts.forEach((p, i) => { if (p.value != null && (maxIdx < 0 || p.value > pts[maxIdx].value)) maxIdx = i; });

  pts.forEach((p, i) => {
    const cx = padL + slot * i + slot / 2;
    const x = cx - bw / 2;
    if (p.value) {
      const y = yOf(p.value);
      const fill = opts.accentAll || !anyOn || p.on ? 'var(--accent)' : 'var(--muted-bar)';
      svg += `<path class="col" data-i="${i}" d="${colPath(x, y, bw, padT + plotH - y, 4)}" fill="${fill}"/>`;
    }
    if (i % labelEvery === 0 || p.on) {
      svg += `<text x="${cx}" y="${H - 6}" text-anchor="middle" class="${p.on ? 'lbl-strong' : ''}">${esc(p.label)}</text>`;
    }
  });
  if (maxIdx >= 0 && pts[maxIdx].value) {
    const cx = padL + slot * maxIdx + slot / 2;
    const tx = Math.min(W - 24, Math.max(padL + 18, cx));
    svg += `<text x="${tx}" y="${yOf(pts[maxIdx].value) - 6}" text-anchor="middle" class="lbl-strong num">${compact(Math.round(pts[maxIdx].value))}</text>`;
  }
  // Hit targets: full-height slots, bigger than the marks
  pts.forEach((p, i) => {
    svg += `<rect class="hit" data-i="${i}" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${plotH}" tabindex="0" aria-label="${esc(p.label)}: ${p.value != null ? money(p.value) : 'no data'}"/>`;
  });
  svg += '</svg>';
  el.innerHTML = svg;

  const show = (rect, evt) => {
    const i = +rect.dataset.i;
    el.classList.add('hovering');
    el.querySelectorAll('path.col').forEach((c) => c.classList.toggle('on', +c.dataset.i === i));
    const r = rect.getBoundingClientRect();
    showTip(pts[i].tip, evt?.clientX ?? r.left + r.width / 2, r.top + 10);
  };
  const clear = () => { el.classList.remove('hovering'); hideTip(); };
  el.querySelectorAll('rect.hit').forEach((rect) => {
    rect.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') show(rect, e); });
    rect.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(rect, e); });
    rect.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') clear(); });
    rect.addEventListener('focus', () => show(rect));
    rect.addEventListener('blur', clear);
    rect.addEventListener('click', (e) => {
      const p = pts[+rect.dataset.i];
      if (opts.onSelect && (e.pointerType === 'mouse' || el._tapped === rect)) { clear(); return opts.onSelect(p); }
      el._tapped = rect;
      show(rect, e);
      e.stopPropagation();
    });
    rect.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && opts.onSelect) { e.preventDefault(); opts.onSelect(pts[+rect.dataset.i]); } });
  });
}

/* ============================================================ tooltip */
const tipEl = $('#tip');
function showTip(html, x, y) {
  tipEl.innerHTML = html;
  tipEl.hidden = false;
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const left = Math.min(window.innerWidth - w - 8, Math.max(8, x - w / 2));
  let top = y - h - 10;
  if (top < 8) top = y + 24;
  tipEl.style.left = left + 'px';
  tipEl.style.top = top + 'px';
}
function hideTip() {
  tipEl.hidden = true;
  document.querySelectorAll('.chart').forEach((c) => { c.classList.remove('hovering'); c._tapped = null; });
}
document.addEventListener('click', (e) => { if (!e.target.closest?.('.chart')) hideTip(); });
window.addEventListener('scroll', () => { if (!tipEl.hidden) hideTip(); }, { passive: true });

let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    document.querySelectorAll('.chart').forEach((el) => { if (el._chart && el.offsetParent) columnChart(el, el._chart.pts, el._chart.opts); });
  }, 150);
});

/* ============================================================ go */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // When a new version of the app is installed, reload once so it shows straight away
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
}
boot();
