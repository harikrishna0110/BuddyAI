'use strict';
/* Junk-free streak + "craving? try this" tips.
 *
 * Each day is marked on the phone: clean (no outside / junk food), junk, or cheat
 * (a cheat meal that was earned). Every 30 clean days in a row earns 1 cheat meal.
 * A cheat day spends one and keeps the streak alive; a junk day resets it.
 * Stored in localStorage as buddy.clean = { "2027-01-01": "clean", ... }.
 * Depends on globals from app.js (store, esc, cap, localISO, parseISO, hash, currentPeriod, render).
 */

const STK_EVERY = 30; // clean days per cheat meal
const STK_KEY = 'buddy.clean';

function stkAll() { try { return JSON.parse(store.get(STK_KEY) || '{}') || {}; } catch { return {}; } }
function stkSet(iso, mark) {
  const m = stkAll();
  if (mark) m[iso] = mark; else delete m[iso];
  store.set(STK_KEY, JSON.stringify(m));
}
const stkAddDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/* Walk every day from the first mark to today and work out streak and cheat meals. */
function stkStats(now = new Date(), skipToday = false) {
  const m = stkAll();
  if (skipToday) delete m[localISO(now)];
  const todayIso = localISO(now);
  const first = Object.keys(m).sort()[0];
  let cur = 0, clean = 0, best = 0, earned = 0, used = 0, lastReset = null;
  if (first) {
    for (let d = parseISO(first); localISO(d) <= todayIso; d = stkAddDays(d, 1)) {
      const iso = localISO(d);
      let mark = m[iso];
      if (iso === todayIso && !mark) break; // today isn't over yet
      if (mark === 'cheat' && earned - used <= 0) mark = 'junk'; // no cheat meal in the bank
      if (mark === 'clean') {
        cur++; clean++;
        if (clean % STK_EVERY === 0) earned++;
      } else if (mark === 'cheat') {
        used++; cur++; // keeps the streak going, but doesn't count toward the next reward
      } else {
        if (cur) lastReset = iso;
        cur = 0; clean = 0;
      }
      best = Math.max(best, cur);
    }
  }
  return {
    bank: skipToday ? earned - used : stkStats(now, true).avail, // cheat meals usable today
    cur, best, earned, used, avail: earned - used,
    toNext: STK_EVERY - (clean % STK_EVERY), progress: clean % STK_EVERY,
    today: m[todayIso] || null, lastReset, started: !!first,
  };
}

/* A line of encouragement that fits where you are in the streak. */
function stkMotivation(S) {
  if (!S.started) return 'Start today: one clean day is the whole goal.';
  if (S.cur === 0) return S.best ? `Your best run is ${S.best} days. Day 1 starts with the next meal.` : 'Day 1 starts with the next meal.';
  if (S.toNext <= 3) return `Only ${S.toNext} more clean day${S.toNext === 1 ? '' : 's'} until you earn a cheat meal 🍕`;
  if (S.cur >= S.best && S.cur > 3) return `This is your best streak ever. Don't hand it to one samosa.`;
  const lines = [
    `${S.cur} day${S.cur === 1 ? '' : 's'} clean. The craving passes in ~10 minutes; the streak stays.`,
    'Abs are made in the kitchen. Every clean meal shows up in the mirror.',
    'Outside food ≈ 2× the oil of home food. Your deficit is hard earned.',
    `${S.toNext} more clean days = 1 guilt-free cheat meal. Cheat on schedule, not on impulse.`,
    "You don't need motivation every day, just don't break the chain.",
  ];
  return lines[hash(localISO(new Date()) + S.cur) % lines.length];
}

/* The tip that fits right now (night snack at night, etc.), else one per hour. */
function stkTips() { return DATA?.menu?.tips || []; }
function stkTipNow(now = new Date()) {
  const tips = stkTips();
  if (!tips.length) return null;
  const night = currentPeriod(now) === 'night' && now.getHours() >= 20;
  const match = night && tips.find((t) => /night/i.test(t.when));
  return match || tips[hash(localISO(now) + now.getHours()) % tips.length];
}

function stkDots(now) {
  const m = stkAll();
  let out = '';
  for (let i = 6; i >= 0; i--) {
    const d = stkAddDays(now, -i), iso = localISO(d);
    const mark = m[iso] || '';
    const sym = { clean: '✓', junk: '✗', cheat: '🍕' }[mark] || (i === 0 ? '·' : '?');
    const name = d.toLocaleDateString('en-IN', { weekday: 'short' });
    out += `<button class="stk-dot ${mark || 'none'}" data-stk="cycle" data-d="${iso}" aria-label="${name}: ${mark || 'not marked'}. Tap to change">
        <span class="stk-sym">${sym}</span><span class="stk-day">${name.slice(0, 2)}</span></button>`;
  }
  return `<div class="stk-dots">${out}</div>`;
}

/* Card on the Today tab */
function streakCard(now = new Date()) {
  const S = stkStats(now);
  const tip = stkTipNow(now);
  const pct = Math.round((S.progress / STK_EVERY) * 100);
  const todayBtns = `<div class="meal-btns">
      <button class="mini-btn" data-stk="clean" aria-pressed="${S.today === 'clean'}">✓ No junk today</button>
      <button class="mini-btn" data-stk="junk" aria-pressed="${S.today === 'junk'}">✗ Had junk</button>
      ${S.bank > 0 || S.today === 'cheat' ? `<button class="mini-btn" data-stk="cheat" aria-pressed="${S.today === 'cheat'}">🍕 Use cheat meal</button>` : ''}
    </div>`;
  return `<section class="panel stk-card">
      <div class="panel-head"><h2>🛡️ Junk-free streak</h2><span class="hint">best ${S.best} day${S.best === 1 ? '' : 's'}</span></div>
      <div class="cal-top"><span class="cal-big">${S.cur}</span><span class="muted">day${S.cur === 1 ? '' : 's'} clean${S.today ? '' : ' · mark today ↓'}</span>
        ${S.avail > 0 ? `<span class="badge stk-bank">🍕 ${S.avail} cheat meal${S.avail === 1 ? '' : 's'} ready</span>` : ''}</div>
      <div class="stk-bar" role="img" aria-label="${S.progress} of ${STK_EVERY} clean days toward the next cheat meal"><div style="width:${pct}%"></div></div>
      <div class="hint">${S.progress} / ${STK_EVERY} clean days to the next cheat meal</div>
      ${stkDots(now)}
      ${todayBtns}
      <p class="stk-quote">${esc(stkMotivation(S))}</p>
      ${tip ? `<div class="stk-tip"><span class="muted">${esc(tip.when)} →</span> <b>${esc(tip.do)}</b></div>` : ''}
      <button class="primary stk-crave" data-stk="crave">😋 Thinking of junk food?</button>
    </section>`;
}

/* Bottom sheet that opens when a craving hits */
function stkCraveOpen() {
  let el = document.getElementById('crave');
  if (!el) {
    el = document.createElement('div');
    el.id = 'crave';
    el.className = 'sheet';
    el.hidden = true;
    el.addEventListener('click', (e) => { if (e.target === el) stkCraveClose(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.hidden) stkCraveClose(); });
    document.body.appendChild(el);
  }
  const S = stkStats();
  const now = new Date();
  const tip = stkTipNow(now);
  const tips = stkTips();
  const stake = S.cur
    ? `You're <b>${S.cur} day${S.cur === 1 ? '' : 's'}</b> clean, and <b>${S.toNext}</b> more earn${S.toNext === 1 ? 's' : ''} a cheat meal. One snack resets it to 0.`
    : 'Today can be Day 1. Get through this craving and the next one is easier.';
  el.innerHTML = `<div class="sheet-card" role="dialog" aria-modal="true" aria-labelledby="cr-title">
      <div class="sheet-head"><b id="cr-title">Pause for 10 minutes ✋</b><button class="icon-btn" data-stk="close" aria-label="Close">✕</button></div>
      <div class="cr-body">
        <p class="cr-stake">${stake}</p>
        <ol class="cr-steps">
          <li>Drink a big glass of water 💧</li>
          <li>Ask: am I hungry, or bored / tired / stressed?</li>
          <li>Still hungry? Pick one of these instead:</li>
        </ol>
        ${tips.length ? `<div class="cr-tips">${tips.map((t) => `<div class="cr-tip ${t === tip ? 'now' : ''}">
            <div class="cr-when">${esc(t.when)}</div><div class="cr-do">→ ${esc(t.do)}</div></div>`).join('')}</div>`
          : '<p class="hint">Add "craving → alternative" pairs in the Menu sheet to see them here.</p>'}
        ${stkFoodGroups()}
        <p class="stk-quote">${esc(stkMotivation(S))}</p>
      </div>
      <div class="cr-actions">
        <button class="primary" data-stk="strong">💪 I'll eat the healthy option</button>
        ${S.bank > 0 && S.today !== 'cheat' ? `<button class="ghost" data-stk="cheat-now">🍕 Use a cheat meal today (${S.bank} ready)</button>` : ''}
      </div>
    </div>`;
  el.hidden = false;
  document.body.classList.add('noscroll');
}
function stkCraveClose() {
  const el = document.getElementById('crave');
  if (el) el.hidden = true;
  document.body.classList.remove('noscroll');
}

/* "Foods in daily menu" table from the sheet (Protein / Fibre / Fat / Carbs) */
function stkFoodGroups() {
  const g = DATA?.menu?.food_groups || {};
  const names = Object.keys(g);
  if (!names.length) return '';
  return `<div class="cr-groups">${names.map((n) => `<div class="cr-group"><span class="cr-gname">${esc(n)}</span>
      ${g[n].map((f) => `<span class="chip">${esc(cap(f))}</span>`).join(' ')}</div>`).join('')}</div>`;
}

/* Panels on the Food tab */
function stkFoodPanels() {
  const tips = stkTips();
  const S = stkStats();
  const tip = stkTipNow();
  return `<section class="panel">
      <div class="panel-head"><h2>😋 Craving? Try this</h2><span class="hint">🛡️ ${S.cur}-day streak</span></div>
      ${tips.length ? `<div class="cr-tips">${tips.map((t) => `<div class="cr-tip ${t === tip ? 'now' : ''}">
          <div class="cr-when">${esc(t.when)}</div><div class="cr-do">→ ${esc(t.do)}</div></div>`).join('')}</div>`
        : '<p class="hint">No tips in the Menu sheet yet.</p>'}
      <button class="ghost small" data-stk="crave" style="margin-top:10px">Thinking of junk food?</button>
    </section>
    ${DATA?.menu?.food_groups && Object.keys(DATA.menu.food_groups).length ? `<section class="panel">
      <div class="panel-head"><h2>🥗 Foods in your menu</h2><span class="hint">from the sheet</span></div>
      ${stkFoodGroups()}
    </section>` : ''}`;
}

/* Re-render without jumping to the top */
function stkRerender() {
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-stk]');
  if (!t) return;
  const act = t.dataset.stk;
  const iso = localISO(new Date());
  const cur = stkAll()[iso];
  if (act === 'crave') return stkCraveOpen();
  if (act === 'close' || act === 'strong') { stkCraveClose(); return; }
  if (act === 'cheat-now') { stkSet(iso, 'cheat'); stkCraveClose(); return stkRerender(); }
  if (act === 'clean' || act === 'junk' || act === 'cheat') {
    if (act === 'junk' && cur !== 'junk' && stkStats().cur >= 3
        && !confirm(`Mark today as junk? Your ${stkStats().cur}-day streak goes back to 0.`)) return;
    stkSet(iso, cur === act ? null : act);
    return stkRerender();
  }
  if (act === 'cycle') {
    // Tap a day to fix it: not marked → clean → junk → cheat (if one is banked) → not marked
    const d = t.dataset.d;
    const m = stkAll()[d] || null;
    const order = [null, 'clean', 'junk', 'cheat'];
    let next = order[(order.indexOf(m) + 1) % order.length];
    if (next === 'cheat') { stkSet(d, null); if (stkStats(new Date(), false).avail <= 0) next = null; }
    stkSet(d, next);
    return stkRerender();
  }
});
