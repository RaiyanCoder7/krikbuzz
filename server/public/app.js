import { applyBall, applyCommentary, applyServerState, ballLabel, createState, overs, runRate } from './state.js';

const MATCH = 'demo';
const st = createState();
const $ = (id) => document.getElementById(id);
const myPredictions = new Map(); // "innings:over" -> bucket
let teams = { a: 'India', b: 'Australia' };
let auth = readAuth();
let leaderboard = [];
let catchingUp = false;

// ---------- tiny helpers (text is always set with textContent / text nodes: no innerHTML, no XSS) ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}
function readAuth() {
  try { const raw = localStorage.getItem('kb_auth'); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function writeAuth(a) {
  try { if (a) localStorage.setItem('kb_auth', JSON.stringify(a)); else localStorage.removeItem('kb_auth'); } catch { /* storage blocked */ }
}
let announceTimer;
function announce(text) {
  const el = $('sr-announcer');
  el.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { el.textContent = text; }, 50);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (auth) headers.Authorization = `Bearer ${auth.token}`;
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    const e = new Error('Network problem. Check your connection and try again.');
    e.status = 0;
    throw e;
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const e = new Error(data?.message || data?.error || `Request failed (${res.status})`);
    e.status = res.status;
    e.data = data;
    if (res.status === 401 && auth) setAuth(null); // token expired or user removed
    throw e;
  }
  return data;
}

// ---------- connection badge and error banner ----------
function setConn(kind, text) {
  const el = $('conn');
  el.className = `badge badge-${kind}`;
  el.textContent = text;
}
function showBanner(message, retry) {
  const b = $('banner');
  b.replaceChildren(h('span', { text: message }), retry ? h('button', { type: 'button', text: 'Try again', onclick: retry }) : null);
  b.hidden = false;
}
const hideBanner = () => { $('banner').hidden = true; };

// ---------- scoreboard and feed ----------
function renderScore() {
  $('sb-innings').textContent = `Innings ${st.innings}`;
  $('sb-team').textContent = st.innings % 2 === 1 ? teams.a : teams.b;
  $('sb-score-vis').textContent = `${st.score.runs}/${st.score.wickets}`;
  $('sb-score-sr').textContent = `${st.score.runs} runs for ${st.score.wickets} wickets`;
  $('sb-overs').textContent = `${overs(st.score.legalBalls)} overs`;
  $('sb-rr').textContent = `run rate ${runRate(st.score.runs, st.score.legalBalls).toFixed(2)}`;
}

function ballItem(ball, isNew) {
  const label = ballLabel(ball);
  const text = ball.commentary;
  return h('li', { id: `ball-${ball.seq}`, class: `k-${label.kind}${isNew ? ' new' : ''}` },
    h('span', { class: 'chip', 'aria-hidden': 'true', text: label.short }),
    h('div', {},
      h('div', { class: 'ball-meta' },
        h('span', { class: 'sr-only', text: `${label.long}. ` }),
        `Over ${ball.over + 1} · ${ball.bowler} to ${ball.batter}`),
      h('p', { class: 'ball-text', text: text || '…' })));
}
function renderFeed() {
  $('feed').replaceChildren(...st.feed.map((b) => ballItem(b, false)));
  $('feed-empty').hidden = st.feed.length > 0;
}
function prependBall(ball) {
  const feed = $('feed');
  feed.prepend(ballItem(ball, true));
  while (feed.children.length > 100) feed.lastElementChild.remove();
  $('feed-empty').hidden = true;
}
function setCommentary(msg) {
  if (!applyCommentary(st, msg)) return;
  const li = $(`ball-${msg.seq}`);
  const p = li && li.querySelector('.ball-text');
  if (!p) return;
  p.textContent = msg.text;
  if (msg.source === 'ai' && !li.querySelector('.tag')) li.querySelector('.ball-meta').append(h('span', { class: 'tag', text: 'AI' }));
}
function renderSummary(s) {
  const box = $('summary');
  box.replaceChildren(
    h('h3', { text: `Innings ${s.innings} summary` }),
    h('p', { text: s.summary }),
    h('ul', {}, ...s.highlights.map((x) => h('li', { text: x }))),
    s.source === 'ai' ? h('p', { class: 'muted', text: 'Written by AI from the scorecard.' }) : null);
  box.hidden = false;
}

// ---------- predictions and leaderboard ----------
const BUCKETS = ['0-5', '6-10', '11+'];
function setPredictMsg(text, isError = false) {
  const el = $('predict-msg');
  el.textContent = text;
  el.className = `msg${isError ? ' error' : ''}`;
}
let predictKey = '';
function renderPredict() {
  const box = $('predict-body');
  const over = st.nextOpenOver;
  const key = `${auth ? auth.user.id : 'anon'}|${st.predictInnings}|${over}|${myPredictions.get(`${st.predictInnings}:${over}`) ?? ''}`;
  if (key === predictKey) return; // nothing changed: leave the buttons (and keyboard focus) alone
  predictKey = key;
  if (over === null) {
    box.replaceChildren(h('p', { class: 'muted', text: 'No over is open right now. Predictions reopen when the next innings starts.' }));
    return;
  }
  const innings = st.predictInnings;
  const mine = myPredictions.get(`${innings}:${over}`);
  const kids = [h('p', {}, `Over ${over + 1} of innings ${innings}: how many runs? Predictions lock when the over starts. Right bucket 10 points, neighbouring bucket 3.`)];
  if (!auth) {
    kids.push(h('button', { type: 'button', class: 'btn', text: 'Log in to predict', onclick: openAuth }));
  } else {
    kids.push(h('div', { class: 'bucket-group', role: 'group', 'aria-label': 'Runs in the next over' },
      ...BUCKETS.map((b) => h('button', {
        type: 'button', class: `btn bucket${mine === b ? ' selected' : ''}`, 'aria-pressed': String(mine === b),
        disabled: Boolean(mine), text: `${b} runs`, onclick: () => predict(innings, over, b),
      }))));
    if (mine) kids.push(h('p', { class: 'muted', text: `Your prediction for this over: ${mine}.` }));
  }
  box.replaceChildren(...kids);
}
async function predict(innings, over, bucket) {
  setPredictMsg('Saving…');
  try {
    await api(`/matches/${MATCH}/predictions`, { method: 'POST', body: { innings, over, bucket } });
    myPredictions.set(`${innings}:${over}`, bucket);
    setPredictMsg(`Locked in: ${bucket} runs for over ${over + 1}.`);
    renderPredict();
    loadMine();
  } catch (e) {
    const code = e.data?.error;
    if (code === 'over_locked') setPredictMsg('Too late: that over has already started.', true);
    else if (code === 'already_predicted') { myPredictions.set(`${innings}:${over}`, bucket); setPredictMsg('You already predicted this over.', true); renderPredict(); }
    else if (e.status === 401) { setPredictMsg('Please log in to predict.', true); openAuth(); }
    else setPredictMsg(e.message, true);
  }
}
async function loadMine() {
  if (!auth) return renderMine([]);
  try {
    const { predictions } = await api(`/matches/${MATCH}/predictions/mine`);
    for (const p of predictions) myPredictions.set(`${p.innings}:${p.over}`, p.bucket);
    renderMine(predictions);
    renderPredict();
  } catch { /* the rest of the page still works */ }
}
function renderMine(list) {
  $('my-preds').replaceChildren(...list.slice(0, 8).map((p) =>
    h('li', { text: `Innings ${p.innings}, over ${p.over + 1}: ${p.bucket} runs, ${p.scored ? `${p.points} points` : 'waiting for the over to end'}` })));
  $('my-empty').hidden = list.length > 0;
}
function renderLeaderboard(entries) {
  leaderboard = entries;
  $('leaderboard').replaceChildren(...entries.slice(0, 20).map((e) => {
    const me = auth && auth.user.id === e.userId;
    return h('li', { class: me ? 'me' : '' },
      h('span', { class: 'rank', text: `${e.rank}.` }),
      h('span', { class: 'name', text: me ? `${e.name} (you)` : e.name }),
      h('span', { text: `${e.points} pts` }));
  }));
  $('lb-empty').hidden = entries.length > 0;
}

// ---------- chat ----------
function addChat(m) {
  const list = $('chat-list');
  if (list.querySelector(`[data-id="${m.id}"]`)) return; // our own message comes back over the socket
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  list.append(h('li', { 'data-id': String(m.id) }, h('strong', { text: m.name }), h('span', { text: m.text })));
  while (list.children.length > 100) list.firstElementChild.remove();
  $('chat-empty').hidden = true;
  if (nearBottom) list.scrollTop = list.scrollHeight;
}
function renderChatForm() {
  $('chat-form').hidden = !auth;
  $('chat-login').hidden = Boolean(auth);
}
$('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('chat-text');
  const text = input.value.trim();
  if (!text) return;
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  $('chat-err').textContent = '';
  try {
    const { message } = await api(`/matches/${MATCH}/chat`, { method: 'POST', body: { text } });
    input.value = '';
    addChat(message);
  } catch (err) {
    if (err.status === 429) $('chat-err').textContent = `Slow down a little. Try again in ${Math.ceil((err.data?.retryAfterMs ?? 1000) / 1000)}s.`;
    else if (err.status === 422) $('chat-err').textContent = `That message was blocked${err.data?.reason ? ` (${err.data.reason})` : ''}. Please keep it friendly.`;
    else if (err.status === 401) { $('chat-err').textContent = 'Please log in to chat.'; openAuth(); }
    else $('chat-err').textContent = err.message;
  } finally {
    btn.disabled = false;
    input.focus();
  }
});

// ---------- ask the match ----------
const SUGGESTIONS = ['Who is the top scorer?', "What's the run rate?", 'Who has taken the most wickets?', 'How many sixes?'];
async function ask(question) {
  $('ask-empty').hidden = true;
  const answer = h('p', { class: 'a', text: 'Thinking…' });
  const item = h('li', { class: 'qa', 'aria-busy': 'true' }, h('p', { class: 'q' }, h('strong', { text: 'You: ' }), question), answer);
  $('ask-list').prepend(item);
  try {
    const r = await api(`/matches/${MATCH}/ask`, { method: 'POST', body: { question } });
    answer.textContent = r.answer;
    if (!r.grounded) answer.classList.add('refused');
  } catch (e) {
    answer.textContent = e.status === 429 ? 'Too many questions in a row. Wait a moment and try again.' : e.message;
    answer.classList.add('refused');
  } finally {
    item.removeAttribute('aria-busy');
  }
}
$('ask-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('ask-text').value.trim();
  if (!q) return;
  $('ask-text').value = '';
  ask(q);
});
$('ask-chips').replaceChildren(...SUGGESTIONS.map((q) => h('button', { type: 'button', class: 'chip-btn', text: q, onclick: () => ask(q) })));

// ---------- auth ----------
let authMode = 'login';
function setAuth(a) {
  auth = a;
  writeAuth(a);
  renderAuth();
  renderChatForm();
  if (!a) myPredictions.clear();
  loadMine();
  renderPredict();
  renderLeaderboard(leaderboard);
}
function renderAuth() {
  $('whoami').hidden = !auth;
  $('whoami').textContent = auth ? `Hi, ${auth.user.name}` : '';
  const btn = $('auth-btn');
  btn.textContent = auth ? 'Log out' : 'Log in';
}
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === 'signup';
  $('auth-title').textContent = signup ? 'Create your account' : 'Log in';
  $('auth-submit').textContent = signup ? 'Sign up' : 'Log in';
  $('auth-toggle').textContent = signup ? 'Have an account? Log in' : 'Need an account? Sign up';
  $('auth-name-row').hidden = !signup;
  $('auth-name').required = signup;
  $('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
  $('auth-err').textContent = '';
}
function openAuth() {
  setAuthMode('login');
  const d = $('auth-dialog');
  if (!d.open) d.showModal();
  $('auth-email').focus();
}
$('auth-btn').addEventListener('click', () => { if (auth) setAuth(null); else openAuth(); });
document.querySelectorAll('[data-open-auth]').forEach((b) => b.addEventListener('click', openAuth));
$('auth-toggle').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'signup' : 'login'));
$('auth-close').addEventListener('click', () => $('auth-dialog').close());
$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const name = $('auth-name').value.trim();
  const err = $('auth-err');
  if (!email || password.length < 8 || (authMode === 'signup' && !name)) {
    err.textContent = authMode === 'signup' ? 'Enter a name, an email and a password of at least 8 characters.' : 'Enter your email and password.';
    return;
  }
  $('auth-submit').disabled = true;
  err.textContent = '';
  try {
    const body = authMode === 'signup' ? { email, password, name } : { email, password };
    const res = await api(`/auth/${authMode}`, { method: 'POST', body });
    $('auth-dialog').close();
    $('auth-password').value = '';
    setAuth({ token: res.token, user: res.user });
  } catch (e2) {
    err.textContent = e2.message;
  } finally {
    $('auth-submit').disabled = false;
  }
});

// ---------- tabs (arrow keys, Home/End) ----------
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab, focus) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).classList.toggle('active', on);
  }
  if (focus) tab.focus();
}
tabs.forEach((t) => t.addEventListener('click', () => selectTab(t, false)));
document.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  selectTab(tabs[next], true);
});

// ---------- realtime ----------
let ws = null;
let retries = 0;
let retryTimer = null;
let watchdog = null;
let catchupTimer = null;

function connect() {
  clearTimeout(retryTimer);
  setConn('connecting', retries === 0 ? 'Connecting…' : 'Reconnecting…');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  // since = the last ball we have: the server replays everything after it, in order, before going live
  ws = new WebSocket(`${proto}://${location.host}/ws?matchId=${MATCH}&since=${st.lastSeq}`);
  ws.onopen = () => {
    retries = 0;
    catchingUp = true;
    setConn('connecting', 'Catching up…');
    armWatchdog();
    clearTimeout(catchupTimer);
    catchupTimer = setTimeout(() => finishCatchUp(), 4000); // safety net if "caught_up" never arrives
  };
  ws.onmessage = (ev) => {
    armWatchdog();
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleMessage(msg);
  };
  ws.onclose = () => {
    clearTimeout(watchdog);
    clearTimeout(catchupTimer);
    setConn('offline', 'Offline. Reconnecting…');
    const delay = Math.min(15000, 1000 * 2 ** retries) * (0.5 + Math.random() / 2);
    retries += 1;
    retryTimer = setTimeout(connect, delay);
  };
  ws.onerror = () => { /* onclose follows */ };
}
function armWatchdog() {
  clearTimeout(watchdog);
  // the demo match sends a ball every ~2.5s; silence for 30s means the connection is dead
  watchdog = setTimeout(() => { if (ws) ws.close(); }, 30000);
}
function finishCatchUp() {
  if (!catchingUp) return;
  catchingUp = false;
  setConn('live', 'Live');
}
function handleMessage(m) {
  switch (m.type) {
    case 'ball': {
      const isNew = !st.seen.has(m.seq);
      const events = applyBall(st, m);
      if (isNew) {
        if (st.feed[0] && st.feed[0].seq === m.seq) prependBall(m); else renderFeed();
      }
      renderScore();
      renderPredict();
      if (!catchingUp && events.length) announce(events.map((x) => x.text).join(' '));
      break;
    }
    case 'caught_up': finishCatchUp(); break;
    case 'commentary': setCommentary(m); break;
    case 'leaderboard': renderLeaderboard(m.entries); break;
    case 'chat': addChat(m.message); break;
    case 'innings_summary': renderSummary(m); if (!catchingUp) announce(`Innings ${m.innings} summary: ${m.summary}`); break;
    default: break;
  }
}
document.addEventListener('visibilitychange', () => {
  // phones suspend sockets in the background: reconnect (and replay) the moment the fan is back
  if (document.visibilityState === 'visible' && (!ws || ws.readyState > 1)) { retries = 0; connect(); }
});

// ---------- startup ----------
async function loadSecondary() {
  api(`/matches/${MATCH}/leaderboard`).then((r) => renderLeaderboard(r.leaderboard)).catch(() => {});
  api(`/matches/${MATCH}/chat`).then((r) => { r.messages.forEach(addChat); }).catch(() => {});
  api(`/matches/${MATCH}/summaries`).then((r) => { if (r.summaries[0]) renderSummary(r.summaries[0]); }).catch(() => {});
  loadMine();
}
async function init() {
  hideBanner();
  $('loading').hidden = false;
  try {
    const [matches, state] = await Promise.all([api('/matches'), api(`/matches/${MATCH}/state`)]);
    const m = matches.matches.find((x) => x.id === MATCH);
    if (m) teams = { a: m.teamA, b: m.teamB };
    applyServerState(st, state);
    const { balls } = await api(`/matches/${MATCH}/balls?since=${Math.max(0, state.lastSeq - 40)}`);
    for (const b of balls) applyBall(st, b);
    $('loading').hidden = true;
    $('scoreboard').hidden = false;
    $('layout').hidden = false;
    renderScore();
    renderFeed();
    renderPredict();
    renderChatForm();
    renderAuth();
    loadSecondary();
    if (!ws) connect();
  } catch (e) {
    $('loading').hidden = true;
    showBanner(`Could not load the match. ${e.message}`, init);
    setConn('offline', 'Offline');
  }
}
init();
