import { I18N } from './i18n.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
const status = s => $('#status').textContent = s;
const API = 'https://api.chess.com/pub/player/';
const MONTHS = 3; // shortcut: last 3 months of games only, raise it if older history matters (past months are cached)
const TCS = ['bullet', 'blitz', 'rapid', 'daily'];
const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

let LANG = localStorage.getItem('lang') || 'en'; // English first; a visitor's own choice is remembered
const t = (k, ...a) => { const v = I18N[LANG][k]; return typeof v === 'function' ? v(...a) : v; };

// ---------- pure helpers (self-checked below) ----------

// Accepts "nick", "@nick", or a profile link like chess.com/member/nick or chess.com/ru/member/nick.
// Returns the lowercase username, or throws a user-facing error key.
export function parseNick(input) {
  const s = input.trim();
  if (/chess\.com\/(?:[a-z-]+\/)?game\//i.test(s)) throw new Error('gameLink');
  const m = s.match(/chess\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:member|players|stats\/[a-z]+\/[a-z]+)\/([\w-]+)/i);
  const nick = (m ? m[1] : s.replace(/^@/, '')).toLowerCase();
  if (!/^[\w-]{3,25}$/.test(nick)) throw new Error('badInput');
  return nick;
}

export function movetext(pgn) {
  return pgn.replace(/\[[^\]]*\]/g, ' ').replace(/\{[^}]*\}/g, ' ').replace(/\d+\.(\.\.)?/g, ' ')
    .trim().split(/\s+/).filter(x => x && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(x));
}

export function openingName(url) {
  if (!url) return '';
  const words = decodeURIComponent(url.split('/').pop()).split('-');
  const cut = words.findIndex(w => /^\d/.test(w));
  const name = cut < 0 ? words : words.slice(0, cut);
  const fam = name.findIndex(w => /^(Opening|Defense|Game|Gambit|Attack|System)$/.test(w));
  return name.slice(0, fam < 0 ? name.length : fam + 1).join(' ');
}

const feats = sans => ({
  n: sans.length,
  checks: sans.filter(m => /[+#]/.test(m)).length,
  storm: sans.slice(0, 25).some(m => /^[gh](x[a-h])?[45]/.test(m)), // g/h pawn advanced to the 4th/5th rank early
  long: sans.some(m => m.startsWith('O-O-O')),
});

// 50 = plays like his opponents; >50 more attacking. Each pair is [player, opponents].
export function aggression(pairs) {
  const v = pairs.filter(([a, b]) => isFinite(a) && isFinite(b)).map(([a, b]) => Math.log((a + 1) / (b + 1)));
  return v.length ? Math.round(50 + 50 * Math.tanh(1.5 * v.reduce((s, x) => s + x, 0) / v.length)) : 50;
}

const throwsKey = (f, k) => { try { f(); } catch (e) { return e.message === k; } return false; };
console.assert(parseNick(' TheLegendBulldog ') === 'thelegendbulldog' && parseNick('@hikaru') === 'hikaru'
  && parseNick('https://www.chess.com/member/TheLegendBulldog') === 'thelegendbulldog'
  && parseNick('chess.com/ru/member/hikaru?tab=games') === 'hikaru'
  && parseNick('https://www.chess.com/players/hikaru') === 'hikaru'
  && throwsKey(() => parseNick('https://www.chess.com/game/live/123'), 'gameLink')
  && throwsKey(() => parseNick('a b'), 'badInput'), 'parseNick');
console.assert(movetext('[Event "x"]\n\n1. e4 {[%clk 0:03:00]} 1... e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0').join() === 'e4,e5,Qh5,Nc6,Bc4,Nf6,Qxf7#', 'movetext');
console.assert(openingName('https://www.chess.com/openings/Sicilian-Defense-Old-Sicilian-3.d4') === 'Sicilian Defense', 'opening');
console.assert(openingName('https://www.chess.com/openings/Caro-Kann-Defense') === 'Caro Kann Defense', 'opening2');
console.assert(aggression([[5, 5], [10, 10]]) === 50 && aggression([[20, 5]]) > 60 && aggression([[5, 20]]) < 40, 'aggression');

// ---------- data ----------

const thisMonth = new Date().toISOString().slice(0, 7).replace('-', '/');
// Finished months never change, so they live in the browser cache: no database needed.
async function getJSON(url) {
  const immutable = /\/games\/\d{4}\/\d{2}$/.test(url) && !url.endsWith(thisMonth);
  const cache = immutable && self.caches && await caches.open('chesscom-v1'); // caches is missing outside http(s)
  const hit = cache && await cache.match(url);
  let r = hit;
  if (!r) { try { r = await fetch(url); } catch { throw new Error('netErr'); } }
  if (r.status === 404) throw new Error('notFound');
  if (r.status === 429) throw new Error('rateLimit');
  if (!r.ok) throw new Error(t('httpErr', r.status));
  if (cache && !hit) await cache.put(url, r.clone());
  return r.json();
}

function digest(g, me) {
  const white = g.white.username.toLowerCase() === me;
  const p = white ? g.white : g.black, o = white ? g.black : g.white;
  const res = p.result === 'win' ? 'W' : DRAWS.has(p.result) ? 'D' : 'L';
  const sans = movetext(g.pgn);
  return {
    g, white, res, opp: o, rating: p.rating, time: g.time_class, end: g.end_time,
    how: res === 'W' ? o.result : p.result,
    moves: Math.ceil(sans.length / 2),
    opening: openingName(g.eco || (g.pgn.match(/\[ECOUrl "([^"]+)"/) || [])[1]),
    me: feats(sans.filter((_, i) => (i % 2 === 0) === white)),
    them: feats(sans.filter((_, i) => (i % 2 === 0) !== white)),
  };
}

let D = null, TC = 'all';

async function load(raw) {
  raw = decodeURIComponent(raw);
  document.body.classList.toggle('landing', !raw.trim()); // landing has its own big search, so the header one hides
  if (!raw.trim()) { D = null; $('#dossier').hidden = true; $('#empty').hidden = false; document.title = t('appTitle'); return; }
  try {
    const nick = parseNick(raw);
    $('#q').value = nick;
    status(t('loading'));
    scrollTo({ top: 0, behavior: 'smooth' }); // a new dossier always starts at the top, so the loading line is in view
    const [profile, stats, { archives }] = await Promise.all(
      [API + nick, API + nick + '/stats', API + nick + '/games/archives'].map(getJSON));
    const months = await Promise.all(archives.slice(-MONTHS).map(getJSON));
    const games = months.flatMap(m => m.games)
      .filter(g => g.rules === 'chess' && g.pgn && g.white.result !== 'aborted' && g.black.result !== 'aborted')
      .map(g => digest(g, nick)).sort((a, b) => b.end - a.end);
    D = { nick, profile, stats, games };
    TC = 'all';
    $('#empty').hidden = true;
    $('#dossier').hidden = false;
    renderAll();
    status('');
    scrollTo(0, 0);
  } catch (e) { status(t('err', I18N[LANG][e.message] ? t(e.message) : e.message)); }
}

// ---------- dossier ----------

const date = s => new Date(s * 1000).toLocaleDateString(t('locale'), { day: 'numeric', month: 'short', year: 'numeric' });
function ago(s) {
  const d = s - Date.now() / 1000, rtf = new Intl.RelativeTimeFormat(t('locale'), { numeric: 'auto' });
  for (const [u, n] of [['day', 86400], ['hour', 3600], ['minute', 60]]) if (Math.abs(d) >= n) return rtf.format(Math.round(d / n), u);
  return t('justNow');
}

function renderAll() {
  if (!D) return;
  document.title = t('dossierTitle', D.profile.username);
  renderProfile();
  render();
}

function renderProfile() {
  const p = D.profile, s = D.stats;
  const facts = [
    [t('joined'), date(p.joined)], [t('online'), ago(p.last_online)], [t('followers'), p.followers?.toLocaleString(t('locale'))],
    [t('account'), p.status], [t('league'), p.league], [t('streamer'), p.is_streamer ? t('yes') : ''], [t('fide'), s.fide || ''],
  ].filter(([, v]) => v);
  $('#profile').innerHTML = `
    ${p.avatar ? `<img class="avatar" src="${esc(p.avatar)}" alt="">` : ''}
    <div>
      <div class="handle">${p.title ? `<span class="title">${esc(p.title)}</span>` : ''}${esc(p.username)}</div>
      <div class="meta">${[p.name, p.location, p.country?.split('/').pop()].filter(Boolean).map(esc).join(' · ')}
        · <a href="${esc(p.url)}" target="_blank" rel="noopener">${t('profileLink')}</a></div>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    </div>`;

  const cells = TCS.filter(tc => s['chess_' + tc]).map(tc => {
    const r = s['chess_' + tc], rec = r.record;
    return `<div><div class="label">${t('tc')[tc]}</div><div class="big">${r.last.rating}</div>
      <div class="small">${t('peak')} ${r.best?.rating ?? '—'} · +${rec.win} =${rec.draw} −${rec.loss}</div></div>`;
  });
  if (s.tactics?.highest) cells.push(`<div><div class="label">${t('tactics')}</div><div class="big">${s.tactics.highest.rating}</div><div class="small">${t('max')}</div></div>`);
  if (s.puzzle_rush?.best) cells.push(`<div><div class="label">${t('rush')}</div><div class="big">${s.puzzle_rush.best.score}</div><div class="small">${t('bestScore')}</div></div>`);
  $('#ratings').innerHTML = cells.join('');
}

function render() {
  const S = TC === 'all' ? D.games : D.games.filter(d => d.time === TC);
  const counts = Object.fromEntries(TCS.map(tc => [tc, D.games.filter(d => d.time === tc).length]));
  $('#filter').innerHTML = ['all', ...TCS].filter(tc => tc === 'all' || counts[tc]).map(tc =>
    `<button data-tc="${tc}" aria-pressed="${tc === TC}">${t('tc')[tc]}</button>`).join('') +
    `<span class="small">${t('gamesFor', S.length, MONTHS)}</span>`;
  if (!S.length) { ['#overview', '#style', '#rating', '#endings', '#h2h', '#op-w', '#op-b', '#games'].forEach(id => $(id).innerHTML = `<p class="note">${t('noGames')}</p>`); return; }
  renderOverview(S); renderStyle(S); renderRating(S); renderEndings(S); renderH2H(S);
  $('#op-w').innerHTML = openingTable(S.filter(d => d.white));
  $('#op-b').innerHTML = openingTable(S.filter(d => !d.white));
  renderGames(S);
}

const wdl = list => list.reduce((c, d) => (c[d.res]++, c), { W: 0, D: 0, L: 0, n: list.length });
const wdlBar = (c, thin) => `<div class="wdl${thin ? ' thin' : ''}" role="img" aria-label="${t('wdlAria', c.W, c.D, c.L)}">${
  ['W', 'D', 'L'].filter(k => c[k]).map(k => `<span class="${k}" style="flex:${c[k]}">${thin ? '' : pct(c[k], c.n)}</span>`).join('')}</div>`;
const scorePct = c => pct(c.W + c.D / 2, c.n);

function renderOverview(S) {
  const rows = [[t('total'), S], [t('asWhite'), S.filter(d => d.white)], [t('asBlack'), S.filter(d => !d.white)]];
  $('#overview').innerHTML = rows.map(([name, list]) => { const c = wdl(list); return c.n ? `
    <div class="row"><span>${name}</span>${wdlBar(c)}<span class="num">+${c.W} =${c.D} −${c.L} · ${scorePct(c)}</span></div>` : ''; }).join('') +
    `<p class="note">${t('wdlNote')}</p>`;
}

function renderStyle(S) {
  const sum = f => S.reduce((s, d) => s + f(d), 0);
  const wins = S.filter(d => d.res === 'W'), losses = S.filter(d => d.res === 'L');
  const rate = (list, f) => list.length ? 100 * list.filter(f).length / list.length : NaN;
  const vals = [
    [100 * sum(d => d.me.checks) / sum(d => d.me.n), 100 * sum(d => d.them.checks) / sum(d => d.them.n)],
    [rate(S, d => d.me.storm), rate(S, d => d.them.storm)],
    [rate(S, d => d.me.long), rate(S, d => d.them.long)],
    [rate(wins, d => d.moves <= 30), rate(losses, d => d.moves <= 30)],
    [rate(wins, d => d.how === 'checkmated'), rate(losses, d => d.how === 'checkmated')],
  ];
  const a = aggression(vals);
  const v = t('verdict'), verdict = a >= 62 ? v.att : a <= 38 ? v.pos : v.uni;
  const fmt = x => isFinite(x) ? x.toFixed(1) : '—';
  const c = wdl(S), sc = t('scale');
  $('#style').innerHTML = `
    <div class="score"><span class="big">${a}</span><span><b>${verdict}</b><br><span class="small">${t('aggrLabel')}</span></span></div>
    <div class="scale" role="img" aria-label="${t('aggrAria', a)}"><i style="left:${a}%"></i></div>
    <div class="scale-l"><span>${sc[0]}</span><span>${sc[1]}</span><span>${sc[2]}</span></div>
    <table><thead><tr><th>${t('metric')}</th><th class="n">${esc(D.profile.username)}</th><th class="n">${t('opponents')}</th></tr></thead><tbody>
    ${vals.map((r, i) => `<tr><td>${t('st')[i]}</td><td class="n">${fmt(r[0])}</td><td class="n">${fmt(r[1])}</td></tr>`).join('')}
    <tr><td>${t('drawsPct')}</td><td class="n">${pct(c.D, c.n)}</td><td class="n"></td></tr>
    <tr><td>${t('avgLen')}</td><td class="n">${Math.round(sum(d => d.moves) / S.length)}</td><td class="n"></td></tr>
    </tbody></table>
    <p class="note">${t('styleNote')}</p>`;
}

function renderEndings(S) {
  const how = t('how');
  const group = (title, list, cls) => {
    if (!list.length) return '';
    const by = {};
    list.forEach(d => by[d.how] = (by[d.how] || 0) + 1);
    const max = Math.max(...Object.values(by));
    return `<h4>${title} · ${list.length}</h4>` + Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
      `<div><span>${how[k] || esc(k)}</span><b class="${cls}" style="width:${100 * v / max}%"></b><span class="num">${v} · ${pct(v, list.length)}</span></div>`).join('');
  };
  $('#endings').innerHTML = `<div class="bars">
    ${group(t('wins'), S.filter(d => d.res === 'W'), 'W')}
    ${group(t('losses'), S.filter(d => d.res === 'L'), 'L')}
    ${group(t('draws'), S.filter(d => d.res === 'D'), 'D')}</div>`;
}

function openingTable(list) {
  if (!list.length) return `<p class="note">${t('noColor')}</p>`;
  const by = new Map();
  list.forEach(d => by.set(d.opening, [...(by.get(d.opening) || []), d]));
  const top = [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 8);
  return `<table><thead><tr><th>${t('opening')}</th><th class="n">${t('games')}</th><th></th><th class="n">${t('points')}</th></tr></thead><tbody>${
    top.map(([name, ds]) => { const c = wdl(ds); return `<tr><td>${esc(name || t('unknownOpening'))}</td><td class="n">${c.n}</td><td>${wdlBar(c, true)}</td><td class="n">${scorePct(c)}</td></tr>`; }).join('')
  }</tbody></table>`;
}

function renderRating(S) {
  const W = 760, H = 220, P = { l: 48, r: 16, t: 10, b: 26 }, tcName = t('tc');
  const series = TCS.filter(tc => S.some(d => d.time === tc))
    .map(tc => ({ tc, pts: S.filter(d => d.time === tc).map(d => [d.end, d.rating]).reverse() }));
  const all = series.flatMap(s => s.pts);
  const [x0, x1] = [Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0]))];
  const lo = Math.floor((Math.min(...all.map(p => p[1])) - 20) / 50) * 50, hi = Math.ceil((Math.max(...all.map(p => p[1])) + 20) / 50) * 50;
  const x = v => P.l + (v - x0) / (x1 - x0 || 1) * (W - P.l - P.r);
  const y = r => P.t + (hi - r) / (hi - lo) * (H - P.t - P.b);
  const step = Math.max(50, Math.ceil((hi - lo) / 4 / 50) * 50);
  let grid = '';
  for (let r = lo; r <= hi; r += step) grid += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(r)}" y2="${y(r)}" stroke="var(--rule)"/><text x="${P.l - 8}" y="${y(r) + 4}" text-anchor="end">${r}</text>`;
  const lines = series.map(s => s.pts.length > 2
    ? `<polyline fill="none" stroke="var(--s-${s.tc})" stroke-width="2" stroke-linejoin="round" points="${s.pts.map(([v, r]) => `${x(v).toFixed(1)},${y(r).toFixed(1)}`).join(' ')}"/>`
    : s.pts.map(([v, r]) => `<circle cx="${x(v)}" cy="${y(r)}" r="4" fill="var(--s-${s.tc})"/>`).join('')).join('');
  const last = s => s.pts[s.pts.length - 1][1];
  $('#rating').innerHTML = `
    ${series.length > 1 ? `<div class="legend">${series.map(s => `<span><i style="background:var(--s-${s.tc})"></i>${tcName[s.tc]} · ${last(s)}</span>`).join('')}</div>` : `<div class="legend"><span>${tcName[series[0].tc]} · ${t('now')} ${last(series[0])}</span></div>`}
    <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('ratingAria', series.map(s => t('fromTo', tcName[s.tc], s.pts[0][1], last(s))).join(', '))}">
      ${grid}${lines}
      <text x="${P.l}" y="${H - 6}">${date(x0)}</text><text x="${W - P.r}" y="${H - 6}" text-anchor="end">${date(x1)}</text>
      <line class="cross" y1="${P.t}" y2="${H - P.b}" stroke="var(--ink)" visibility="hidden"/><g class="dots"></g>
    </svg><div class="tip" hidden></div></div>`;

  const svg = $('#rating svg'), tip = $('#rating .tip'), cross = svg.querySelector('.cross'), dots = svg.querySelector('.dots');
  svg.onpointermove = e => {
    const box = svg.getBoundingClientRect(), px = (e.clientX - box.left) / box.width * W;
    if (px < P.l || px > W - P.r) return svg.onpointerleave();
    const at = x0 + (px - P.l) / (W - P.l - P.r) * (x1 - x0);
    const near = series.map(s => [s, s.pts.reduce((b, p) => Math.abs(p[0] - at) < Math.abs(b[0] - at) ? p : b)]);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    dots.innerHTML = near.map(([s, p]) => `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="4.5" fill="var(--s-${s.tc})" stroke="var(--paper)" stroke-width="2"/>`).join('');
    tip.hidden = false;
    tip.style.left = px / W * 100 + '%'; tip.style.top = Math.min(...near.map(([, p]) => y(p[1]))) / H * 100 + '%';
    tip.textContent = date(at) + ' · ' + near.map(([s, p]) => `${tcName[s.tc]} ${p[1]}`).join(' · ');
  };
  svg.onpointerleave = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dots.innerHTML = ''; };
}

function renderH2H(S) {
  const me = localStorage.getItem('me') || '';
  const vs = me && me !== D.nick ? S.filter(d => d.opp.username.toLowerCase() === me) : [];
  const flip = { W: 'L', L: 'W', D: 'D' };
  const c = wdl(vs.map(d => ({ res: flip[d.res] })));
  $('#h2h').innerHTML = `
    <form class="h2h-form"><input name="me" value="${esc(me)}" placeholder="${t('myNick')}" aria-label="${t('myNickAria')}"><button class="ghost">${t('compare')}</button></form>
    ${!me ? `<p class="note">${t('h2hHint')}</p>`
      : me === D.nick ? `<p class="note">${t('itsYou')}</p>`
      : !vs.length ? `<p class="note">${t('noH2H', MONTHS)}</p>`
      : `<div class="row"><span>${t('you')}</span>${wdlBar(c)}<span class="num">+${c.W} =${c.D} −${c.L} · ${scorePct(c)}</span></div>
         ${gamesTable(vs.slice(0, 6))}`}`;
  $('#h2h form').onsubmit = e => {
    e.preventDefault();
    let v = '';
    try { v = e.target.me.value.trim() ? parseNick(e.target.me.value) : ''; } catch { return; }
    localStorage.setItem('me', v); renderH2H(S);
  };
}

function gamesTable(list) {
  const how = t('how'), res = t('res'), tc = t('tc');
  return `<table><thead><tr><th>${t('thDate')}</th><th>${t('thTc')}</th><th>${t('thOpp')}</th><th>${t('thRes')}</th><th>${t('opening')}</th><th class="n">${t('thMoves')}</th><th></th></tr></thead><tbody>${
    list.map(d => `<tr>
      <td>${date(d.end)}</td><td>${tc[d.time]}</td>
      <td><span class="dot ${d.white ? 'b' : ''}" title="${d.white ? t('oppBlack') : t('oppWhite')}"></span>
        <a href="#${encodeURIComponent(d.opp.username.toLowerCase())}">${esc(d.opp.username)}</a> <span class="small">${d.opp.rating}</span></td>
      <td><span class="res ${d.res}">${res[d.res]}</span> <span class="small">${how[d.how] || esc(d.how)}</span></td>
      <td>${esc(d.opening || t('unknownOpening'))}</td><td class="n">${d.moves}</td>
      <td><button class="ghost" data-game="${esc(d.g.url)}">${t('analyse')}</button></td></tr>`).join('')
  }</tbody></table>`;
}

function renderGames(S) {
  // shortcut: newest 100 only, add paging if people scroll further
  $('#games').innerHTML = gamesTable(S.slice(0, 100));
}

// ---------- engine + analysis ----------

// Stockfish 17.1 lite, single-threaded: needs no COOP/COEP headers. Finds its .wasm next to the .js.
// Several workers share one game; started on the first review, so other visitors don't download the 7 MB engine.
let engines;
const startEngines = () => engines ||= Array.from({ length: Math.max(1, Math.min(4, navigator.hardwareConcurrency >> 1)) }, () => {
  const w = new Worker('engine/stockfish-17.1-lite-single-03e3232.js');
  w.postMessage('setoption name MultiPV value 3');
  w.postMessage('setoption name Hash value 32'); // per worker; default 16 MB is tight for deeper searches
  return { w, queue: Promise.resolve() };
});
let Chess, Chessground; // loaded together with the first review
// drop analyses cached by older engine settings so they don't eat the localStorage quota
Object.keys(localStorage).filter(k => /^an\d+:/.test(k) && !k.startsWith('an4:')).forEach(k => localStorage.removeItem(k));
const clampCp = v => Math.max(-1000, Math.min(1000, v));
// Top-3 lines from White's view. score is clamped cp (mate = ±1000); mate keeps "mate in N" for display.
// Queued per worker so two searches never share it.
const analyse = (eng, fen, depth = 18) => eng.queue = eng.queue.then(() => new Promise(resolve => {
  const sign = fen.split(' ')[1] === 'w' ? 1 : -1, lines = [];
  let last = 0;
  eng.w.onmessage = ({ data }) => {
    const s = data.match(/score (cp|mate) (-?\d+)/);
    if (s) last = s[1] === 'cp' ? clampCp(+s[2]) : (+s[2] > 0 ? 1000 : -1000);
    const m = data.match(/ multipv (\d+) .*?score (cp|mate) (-?\d+).*? pv (.+)/);
    if (m && !/bound/.test(data)) lines[m[1] - 1] = {
      score: sign * (m[2] === 'cp' ? clampCp(+m[3]) : (+m[3] > 0 ? 1000 : -1000)),
      mate: m[2] === 'mate' ? sign * +m[3] : undefined,
      pv: m[4].trim().split(' ').slice(0, 8),
    };
    if (data.startsWith('bestmove')) {
      const ls = lines.filter(Boolean);
      resolve({ score: ls[0]?.score ?? sign * last, lines: ls }); // no lines = game over (mate 0 / stalemate)
    }
  };
  eng.w.postMessage('position fen ' + fen);
  eng.w.postMessage('go depth ' + depth);
}));

// Win chance in % for White from a White-view centipawn score (lichess formula).
export const winPct = cp => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
// Per-move accuracy from the drop in the mover's win chance (lichess formula).
export const moveAcc = drop => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, drop)) - 3.1669));
console.assert(winPct(0) === 50 && winPct(1000) > 95 && winPct(-1000) < 5 && moveAcc(0) > 99 && moveAcc(30) < 30, 'winPct/moveAcc');

const CLS = ['best', 'good', 'inaccuracy', 'mistake', 'blunder'];
const ICON = { best: '★', good: '✓', inaccuracy: '?!', mistake: '?', blunder: '??' };
let A = null, cur = 0, token = 0, cg = null, pick = -1;

const uciOf = m => m.from + m.to + (m.promotion || '');
function pvToSan(fen, pv) {
  const c = new Chess(fen), out = [];
  for (const u of pv) {
    try { out.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; }
  }
  return out;
}
const evalTxt = l => l.mate !== undefined ? (l.mate > 0 ? '+M' : '−M') + Math.abs(l.mate)
  : Math.abs(l.score) >= 1000 ? (l.score > 0 ? '+M' : '−M') : (l.score > 0 ? '+' : l.score < 0 ? '−' : '') + Math.abs(l.score / 100).toFixed(1);

// Verdict for move k (fens[k] -> fens[k+1]); even k = White (standard start only).
function judge(k) {
  const a = A.evals[k], b = A.evals[k + 1];
  if (!a || !b) return null;
  const white = k % 2 === 0, w0 = winPct(a.score), w1 = winPct(b.score);
  const before = white ? w0 : 100 - w0, after = white ? w1 : 100 - w1, drop = before - after;
  const cls = A.hist[k].san.endsWith('#') || a.lines[0]?.pv[0] === uciOf(A.hist[k]) ? 'best' // any mate is best, even if the engine saw another one
    : drop >= 15 ? 'blunder' : drop >= 10 ? 'mistake' : drop >= 5 ? 'inaccuracy' : 'good';
  return { cls, before, after, acc: moveAcc(drop), white };
}
const badge = (cls, big) => `<span class="badge c-${cls}${big ? ' big' : ''}" title="${t('cls')[cls]}">${ICON[cls]}</span>`;

async function openGame(d) {
  const tk = ++token;
  try {
    [{ Chess }, { Chessground }] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/chess.js@1.0.0/+esm'), import('https://cdn.jsdelivr.net/npm/chessground@9.2.1/+esm')]);
  } catch { status(t('err', t('netErr'))); scrollTo(0, 0); return; }
  if (tk !== token) return; // another game was clicked while loading
  const c = new Chess(); c.loadPgn(d.g.pgn);
  const hist = c.history({ verbose: true }), r = new Chess(), fens = [r.fen()];
  hist.forEach(m => { r.move(m.san); fens.push(r.fen()); });
  const key = 'an4:' + d.g.url; // bump the prefix when the engine or eval format changes
  const evals = JSON.parse(localStorage.getItem(key) || '[]');
  A = { d, hist, fens, evals };
  cur = 0;
  $('#an-title').innerHTML = titleHtml();
  $('.evalbar').classList.toggle('flip', !d.white);
  $('#an').showModal();
  cg ||= Chessground($('#cg'), { viewOnly: true, coordinates: true, animation: { duration: 160 } });
  show(0);
  let next = 0;
  const todo = fens.map((_, i) => i).filter(i => !evals[i]);
  if (!todo.length) return;
  await Promise.all(startEngines().map(async eng => {
    while (tk === token && next < todo.length) { // token changes when the user opens another game or closes the dialog
      const i = todo[next++];
      evals[i] = await analyse(eng, fens[i]);
      if (tk === token) show(cur, true);
    }
  }));
  // saved even when closed halfway: the next opening continues from here
  try { localStorage.setItem(key, JSON.stringify(evals)); } catch { /* storage full: analysis just won't be cached */ }
}

const titleHtml = () => { const g = A.d.g;
  return `${esc(g.white.username)} <span class="small">${g.white.rating}</span> – ${esc(g.black.username)} <span class="small">${g.black.rating}</span>
    <span class="small">· ${t('tc')[A.d.time]} · ${date(A.d.end)}</span>`; };

// Dull knock on wood, synthesised so there is no audio file to download: a dead low body plus a thump of noise,
// with the highs cut twice. Long clean pitches ring, a falling pitch sounds like a drum.
const KNOCK = { hz: 200, fade: .005, cut: 150 }; // body pitch, seconds to die out, highs removed above this
let audio, knock;
function moveSound() {
  audio ||= new AudioContext();
  audio.resume();
  if (!knock) {
    const rate = audio.sampleRate, { hz, fade, cut } = KNOCK, a = 1 - Math.exp(-2 * Math.PI * cut / rate);
    knock = audio.createBuffer(1, rate * .15, rate);
    const ch = knock.getChannelData(0);
    let y = 0, z = 0, peak = 0;
    for (let k = 0; k < ch.length; k++) {
      const s = k / rate, w = 2 * Math.PI * hz * s;
      const x = (Math.sin(w) + .5 * Math.sin(2.3 * w)) * Math.exp(-s / fade) + Math.sin(k * 12.9898) * 43758.5453 % 1 * Math.exp(-s / fade * 2);
      y += a * (x - y); z += a * (y - z); // two gentle low-pass steps
      peak = Math.max(peak, Math.abs(ch[k] = z));
    }
    for (let k = 0; k < ch.length; k++) ch[k] *= .5 / peak;
  }
  const n = audio.createBufferSource();
  n.buffer = knock;
  n.connect(audio.destination);
  n.start();
}

function show(i, quiet) {
  if (!quiet) pick = -1;
  const was = cur;
  cur = Math.max(0, Math.min(A.fens.length - 1, i));
  if (cur !== was) moveSound();
  const fen = A.fens[cur], e = A.evals[cur], m = A.hist[cur - 1], j = cur ? judge(cur - 1) : null;
  const done = A.evals.filter(Boolean).length;

  // board: played move highlighted, green arrow = what should have been played, blue = picked line
  const shapes = [];
  const prevBest = cur && A.evals[cur - 1]?.lines[0]?.pv[0];
  if (j && j.cls !== 'best' && j.cls !== 'good' && prevBest) shapes.push({ orig: prevBest.slice(0, 2), dest: prevBest.slice(2, 4), brush: 'green' });
  const pl = pick >= 0 && e?.lines[pick];
  if (pl) shapes.push({ orig: pl.pv[0].slice(0, 2), dest: pl.pv[0].slice(2, 4), brush: 'blue' });
  cg.set({ fen: fen.split(' ')[0], orientation: A.d.white ? 'white' : 'black', lastMove: m ? [m.from, m.to] : undefined,
    drawable: { autoShapes: shapes } });

  // quality icon on the destination square
  const icon = $('#sq-icon');
  icon.hidden = !j;
  if (j) {
    const f = m.to.charCodeAt(0) - 97, rk = +m.to[1], w = A.d.white;
    icon.className = `sq-icon c-${j.cls}`;
    icon.textContent = ICON[j.cls];
    icon.style.left = `calc(${(w ? f + 1 : 8 - f) * 12.5}% - 14px)`;
    icon.style.top = `calc(${(w ? 8 - rk : rk - 1) * 12.5}% - 8px)`;
  }

  // eval bar
  $('#eb').style.height = e ? `${winPct(e.score)}%` : '50%';
  $('#eb-txt').textContent = e ? evalTxt(e.lines[0] || e) : '';

  // summary: accuracy + counts per class, or progress while the engine works
  if (done < A.fens.length) {
    $('#an-sum').innerHTML = `<div class="progress-label">${t('analysing', done, A.fens.length)}</div>
      <div class="progress"><i style="width:${100 * done / A.fens.length}%"></i></div>`;
  } else {
    const js = A.hist.map((_, k) => judge(k));
    const side = s => js.filter(x => x.white === !s);
    const acc = s => { const l = side(s); return l.length ? Math.round(l.reduce((a, x) => a + x.acc, 0) / l.length) : '—'; };
    const g = A.d.g;
    $('#an-sum').innerHTML = `<table class="sum"><thead><tr><th></th>
      <th class="n"><span class="dot"></span> ${esc(g.white.username)}</th><th class="n"><span class="dot b"></span> ${esc(g.black.username)}</th></tr></thead><tbody>
      <tr class="acc"><td>${t('accuracy')}</td><td class="n">${acc(0)}</td><td class="n">${acc(1)}</td></tr>
      ${CLS.map(c => `<tr><td>${badge(c)} ${t('cls')[c]}</td>${[0, 1].map(s => `<td class="n">${side(s).filter(x => x.cls === c).length}</td>`).join('')}</tr>`).join('')}
      </tbody></table>`;
  }

  // current move card in plain words
  const side = cur % 2 ? 'w' : 'b'; // side that just moved
  $('#an-move').innerHTML = !cur ? `<div class="mv-head"><b>${t('start')}</b></div><p class="small">${t('startHint')}</p>`
    : `<div class="mv-head">${j ? badge(j.cls, true) : ''}<div><b>${Math.ceil(cur / 2)}${cur % 2 ? '.' : '…'} ${esc(m.san)}</b>
         ${j ? `<span class="c-txt-${j.cls}">${t('cls')[j.cls]}</span>` : `<span class="small">${t('calc')}</span>`}</div></div>
       ${j ? `<p>${t('explain')[j.cls]}</p>
         <p class="small">${t('chance', t('sideGen')[side], Math.round(j.before), Math.round(j.after))}</p>
         ${j.cls !== 'best' && j.cls !== 'good' && prevBest ? `<p>${t('better')} <b>${esc(pvToSan(A.fens[cur - 1], [prevBest])[0] || prevBest)}</b> <span class="small">${t('greenArrow')}</span></p>` : ''}` : ''}`;

  // engine's top lines for the side to move now
  const toMove = fen.split(' ')[1];
  $('#an-lines').innerHTML = !e ? `<p class="small">${t('calc')}</p>`
    : !e.lines.length ? `<p class="small">${t('gameOver')}</p>`
    : `<p class="small">${t('toMove')[toMove]} · ${t('lineHint')}</p>` + e.lines.map((l, k) => {
        const san = pvToSan(fen, l.pv);
        return `<button class="line${k === pick ? ' on' : ''}" data-line="${k}"><span class="ev ${l.score >= 0 ? 'ev-w' : 'ev-b'}">${evalTxt(l)}</span>
          <b>${esc(san[0] || l.pv[0])}</b> <span class="small">${esc(san.slice(1, 6).join(' '))}</span></button>`; }).join('');

  // moves table
  let rows = '';
  for (let k = 0; k < A.hist.length; k += 2) {
    const cell = n => { if (n >= A.hist.length) return '<td></td>'; const x = judge(n);
      return `<td><button data-i="${n + 1}" class="mv${cur === n + 1 ? ' cur' : ''}">${x && x.cls !== 'good' ? badge(x.cls) : ''}${esc(A.hist[n].san)}</button></td>`; };
    rows += `<tr><td class="small">${k / 2 + 1}.</td>${cell(k)}${cell(k + 1)}</tr>`;
  }
  $('#an-moves').innerHTML = `<table class="moves"><tbody>${rows}</tbody></table>`;
  // scroll only the moves box; scrollIntoView would also scroll the dialog and push the board away
  const box = $('#an-moves'), curBtn = box.querySelector('.cur');
  if (!quiet && curBtn) box.scrollTop += curBtn.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2;
  drawGraph();
}

function drawGraph() {
  const n = A.fens.length, Wd = 600, H = 100, X = k => Wd * k / Math.max(1, n - 1), Y = s => H * (1 - winPct(s) / 100);
  const pts = A.evals.map((e, k) => e && [X(k), Y(e.score)]).filter(Boolean);
  const area = pts.length ? `M0,${H} ${pts.map(p => `L${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} L${pts[pts.length - 1][0]},${H} Z` : '';
  const dots = A.hist.map((h, k) => { const j = judge(k);
    return j && ['inaccuracy', 'mistake', 'blunder'].includes(j.cls)
      ? `<circle cx="${X(k + 1)}" cy="${Y(A.evals[k + 1].score)}" r="4" class="f-${j.cls}"><title>${Math.ceil((k + 1) / 2)}. ${esc(h.san)} — ${t('cls')[j.cls]}</title></circle>` : ''; }).join('');
  $('#an-graph').innerHTML = `<rect width="${Wd}" height="${H}" fill="#2b2f3a"/><path d="${area}" fill="#f4f5f8"/>
    <line x1="0" x2="${Wd}" y1="${H / 2}" y2="${H / 2}" stroke="#8a90a0" stroke-dasharray="3 4" stroke-width=".8"/>
    <line x1="${X(cur)}" x2="${X(cur)}" y1="0" y2="${H}" stroke="var(--accent)" stroke-width="2"/>${dots}`;
}

function nextMistake() {
  for (let k = cur; k < A.hist.length; k++) {
    const j = judge(k);
    if (j && j.white === A.d.white && (j.cls === 'mistake' || j.cls === 'blunder')) return show(k + 1);
  }
  const btn = $('[data-nav="mistake"]');
  btn.textContent = t('noMistakes');
  setTimeout(() => btn.textContent = t('nextMistake'), 1500);
}

// ---------- language + theme ----------

function applyLang() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-t]').forEach(el => el.textContent = t(el.dataset.t));
  document.querySelectorAll('[data-t-ph]').forEach(el => el.placeholder = t(el.dataset.tPh));
  document.querySelectorAll('[data-t-aria]').forEach(el => el.setAttribute('aria-label', t(el.dataset.tAria)));
  $('#lang').textContent = t('otherLang');
  $('#lang').setAttribute('aria-label', t('otherLangAria'));
  applyTheme();
  if (D) renderAll(); else document.title = t('appTitle');
  if (A && $('#an').open) { $('#an-title').innerHTML = titleHtml(); show(cur); }
}
function applyTheme() {
  $('#theme').textContent = t(document.documentElement.dataset.theme === 'dark' ? 'toLight' : 'toDark');
}
$('#lang').onclick = () => { LANG = LANG === 'ru' ? 'en' : 'ru'; localStorage.setItem('lang', LANG); status(''); applyLang(); };
$('#theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  applyTheme();
};

// ---------- events ----------

$('#search').onsubmit = $('#hero-search').onsubmit = e => {
  e.preventDefault();
  try { location.hash = encodeURIComponent(parseNick(e.target.querySelector('input').value)); }
  catch (err) { status(t('err', t(err.message))); }
};
addEventListener('hashchange', () => load(location.hash.slice(1)));
$('#filter').onclick = e => { const tc = e.target.dataset?.tc; if (tc) { TC = tc; render(); } };
document.addEventListener('click', e => {
  const url = e.target.dataset?.game;
  if (url) openGame(D.games.find(d => d.g.url === url));
});
$('#an-moves').onclick = e => { const b = e.target.closest('[data-i]'); if (b) show(+b.dataset.i); };
$('#an-lines').onclick = e => { const b = e.target.closest('[data-line]'); if (b) { pick = +b.dataset.line === pick ? -1 : +b.dataset.line; show(cur, true); } };
const NAV = { first: () => show(0), prev: () => show(cur - 1), next: () => show(cur + 1), last: () => show(A.fens.length - 1), mistake: nextMistake };
$('.an-nav').onclick = e => { const b = e.target.closest('[data-nav]'); if (b) NAV[b.dataset.nav](); };
$('#an-graph').onclick = e => { const b = e.currentTarget.getBoundingClientRect(); show(Math.round((e.clientX - b.left) / b.width * (A.fens.length - 1))); };
$('#an-close').onclick = () => $('#an').close();
$('#an').onclose = () => token++;
document.addEventListener('keydown', e => {
  if (!$('#an').open) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); show(cur - 1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); show(cur + 1); }
  if (e.key === 'Home') { e.preventDefault(); show(0); }
  if (e.key === 'End') { e.preventDefault(); show(A.fens.length - 1); }
});

applyLang();
load(location.hash.slice(1));
