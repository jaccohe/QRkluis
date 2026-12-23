// QRkluis Ontvanger: koppelt met QRkluis op de telefoon (zelfde koppelcode en protocol als
// js/link.js in de webapp, rol "computer") en geeft elke scan door aan het Windows-programma.
import { joinRoom } from './trystero.js';
import { joinRelay } from './js/relay.js';

const PREFIX = 'QRKLUIS:KOPPEL:1:';
const STORE_KEY = 'qrkluis-ontvanger-koppeling';
const APP_ID = 'qrkluis.jaccohe.github.io';
const MAX_BYTES = 200000;
const HOST_TIMEOUT = 6000;

const $ = (s) => document.querySelector(s);
const host = window.chrome && window.chrome.webview;

// ---------------- Verbinding met het Windows-programma ----------------

const pending = new Map();
let seq = 0;
let appState = null;

function post(msg) { if (host) host.postMessage(msg); }

if (host) {
  host.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'state') { appState = m; renderApp(); }
    else if (m.type === 'sent') { const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m.result || {}); } }
    else if (m.type === 'driverResult') {
      driverBusy = false;
      toast(m.error ? m.error : 'Driver geïnstalleerd. Start de computer opnieuw op als de COM-poort niet verschijnt.');
      renderApp();
    }
  });
}

function sendToHost(value, format) {
  const id = String(++seq);
  return new Promise((resolve) => {
    const t = setTimeout(() => { pending.delete(id); resolve(null); }, HOST_TIMEOUT);
    pending.set(id, (r) => { clearTimeout(t); resolve(r); });
    post({ type: 'scan', id, value, format });
  });
}

// ---------------- Koppelen (zoals js/link.js, rol computer) ----------------

let state = load();
let room = null, scanAction = null, helloAction = null;
let peerId = null, selfUserId = '', checkCode = '';
let status = 'off', errorText = '', joinSeq = 0;

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (s && s.v === 1 && s.room && s.pass) return s;
  } catch (e) { /* kapot */ }
  return null;
}
function save() {
  if (state) localStorage.setItem(STORE_KEY, JSON.stringify(state));
  else localStorage.removeItem(STORE_KEY);
}

function randomToken(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const pairCode = () => (state ? PREFIX + state.room + ':' + state.pass + (state.server ? ':server' : '') : '');

async function makeCheckCode(a, b) {
  const data = new TextEncoder().encode([a, b].sort().join('|'));
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const n = ((h[0] << 16) | (h[1] << 8) | h[2]) % 1000000;
  const s = String(n).padStart(6, '0');
  return s.slice(0, 3) + ' ' + s.slice(3);
}

function setStatus(s, err) { status = s; errorText = err || ''; renderLink(); }

async function connect() {
  if (!state) return;
  await disconnect();
  if (!navigator.onLine) { setStatus('offline'); return; }
  const mySeq = ++joinSeq;
  setStatus('connecting');
  try {
    // Rechtstreeks (WebRTC), of via een server als het netwerk dat blokkeert en de gebruiker daarvoor kiest.
    room = (state.server ? joinRelay : joinRoom)({ appId: APP_ID, password: state.pass }, state.room);
    scanAction = room.makeAction('scan', { kind: 'request' });
    helloAction = room.makeAction('hello');
    const thisRoom = room;

    helloAction.onReceive((ctx) => ctx.byteLength <= 1000);
    helloAction.onMessage(() => {});

    scanAction.onReceive((ctx) => !!state && ctx.userId === state.peer && ctx.byteLength <= MAX_BYTES);
    scanAction.onRequest(async (data, ctx) => {
      if (!state || ctx.userId !== state.peer) return { ok: false };
      if (!data || typeof data.value !== 'string' || !data.value) return { ok: false };
      const format = data.format === 'datamatrix' ? 'datamatrix' : 'qr';
      const result = await sendToHost(data.value, format);
      if (result === null) return { ok: true }; // programma is bezig (bijv. lang typen): wel ontvangen
      const values = Object.values(result);
      return { ok: values.some(Boolean) };
    });

    room.onPeerJoin(async ({ peerId: id, userId }) => {
      if (!selfUserId) selfUserId = (await thisRoom.getSelf()).userId;
      if (!state || room !== thisRoom || userId === selfUserId) return;
      if (!state.peer) { state.peer = userId; save(); }
      if (userId !== state.peer) {
        helloAction.send({ rejected: true }, { target: id }).catch(() => {});
        return;
      }
      peerId = id;
      checkCode = await makeCheckCode(selfUserId, userId);
      setStatus('connected');
      post({ type: 'notify', text: 'Telefoon verbonden' });
    });
    room.onPeerLeave(({ peerId: id }) => {
      if (id !== peerId) return;
      peerId = null;
      setStatus('waiting');
    });
    room.onError((err) => {
      if (err.code === 'relay-failed') setStatus('error', 'Geen contact met de koppelservers. Controleer de internetverbinding; op kantoor kan de firewall ze ook blokkeren.');
      else if (err.code === 'peer-connect-failed' && status !== 'connected') setStatus('error', 'Een directe verbinding lukt niet op dit netwerk. Kies hieronder Koppelen via een server.');
    });

    const self = await room.getSelf();
    if (mySeq !== joinSeq) return;
    selfUserId = self.userId;
    if (status === 'connecting') setStatus('waiting');
  } catch (e) {
    if (mySeq === joinSeq) setStatus('error', 'Koppelen kon niet worden gestart.');
  }
}

async function disconnect() {
  joinSeq++;
  const r = room;
  room = null; scanAction = null; helloAction = null; peerId = null; checkCode = '';
  if (r) { try { await r.leave(); } catch (e) { /* al weg */ } }
  status = 'off';
}

async function startPairing(server) {
  state = { v: 1, server: !!server, room: randomToken(16), pass: randomToken(24), peer: null, at: Date.now() };
  save();
  await connect();
}

async function forget() {
  await disconnect();
  state = null;
  save();
  renderLink();
}

function statusLabel() {
  switch (status) {
    case 'connected': return 'Verbonden met je telefoon' + (state.server ? ' (via server)' : '');
    case 'connecting': return 'Verbinden…';
    case 'waiting': return 'Wacht op je telefoon… Open QRkluis op je telefoon.';
    case 'offline': return 'Geen internet';
    case 'error': return errorText || 'Verbinding mislukt';
    default: return 'Niet verbonden';
  }
}

function renderLink() {
  const pairing = !!state && !state.peer;
  $('#none').hidden = !!state;
  $('#pair').hidden = !pairing;
  $('#paired').hidden = !state || pairing;
  $('#link-server').checked = !!state && !!state.server;
  // Tijdens het koppelen is er geen statusregel: een fout toch laten zien.
  $('#pair-error').textContent = pairing && status === 'error' ? errorText.replace('Kies hieronder', 'Zet hieronder aan:') : '';
  if (pairing && $('#qr').dataset.code !== pairCode()) {
    const q = qrcode(0, 'M');
    q.addData(pairCode());
    q.make();
    $('#qr').innerHTML = q.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
    $('#qr').dataset.code = pairCode();
  }
  if (state && !pairing) {
    const st = $('#link-status');
    st.textContent = statusLabel();
    st.className = 'status ' + status;
    $('#link-check').hidden = status !== 'connected' || !checkCode;
    $('#link-check-code').textContent = checkCode;
    $('#btn-server').hidden = !!state.server || status === 'connected';
    $('#btn-retry').hidden = !(status === 'error' || status === 'offline');
  }
}

// ---------------- Instellingen en status van het programma ----------------

let driverBusy = false;

const inputs = () => [...document.querySelectorAll('[data-set]')];

function collectSettings() {
  const s = Object.assign({}, appState ? appState.settings : {});
  for (const el of inputs()) {
    const k = el.dataset.set;
    if (el.type === 'checkbox') s[k] = el.checked;
    else if ('num' in el.dataset) s[k] = parseInt(el.value, 10) || 0;
    else s[k] = el.value;
  }
  return s;
}

function pushSettings() {
  const s = collectSettings();
  if (appState) appState.settings = s;
  post({ type: 'settings', settings: s });
  renderApp();
}

function el(tag, attrs, text) {
  const e = document.createElement(tag);
  Object.assign(e, attrs || {});
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderApp() {
  if (!appState) return;
  const s = appState.settings;

  // Poortenlijst
  const sel = $('#serial-ports');
  const want = s.serialPort || '';
  const ports = appState.ports.filter((p) => p !== appState.virtualCom.port);
  const opts = [''].concat(ports);
  if (want && !opts.includes(want)) opts.push(want);
  const key = opts.join('|');
  if (sel.dataset.key !== key) {
    sel.innerHTML = '';
    for (const p of opts) sel.append(el('option', { value: p }, p || '(kies een poort)'));
    sel.dataset.key = key;
  }

  for (const e of inputs()) {
    if (document.activeElement === e) continue;
    const v = s[e.dataset.set];
    if (e.type === 'checkbox') e.checked = !!v;
    else e.value = v === undefined || v === null ? '' : String(v);
  }
  for (const f of document.querySelectorAll('[data-show]')) f.hidden = !s[f.dataset.show];

  const hostName = s.network ? 'deze-computer' : '127.0.0.1';
  $('#tcp-addr').textContent = hostName + ':' + s.tcpPort;
  $('#ws-addr').textContent = 'ws://' + hostName + ':' + s.wsPort + '/';
  $('#ws-test').hidden = !(s.ws && appState.ws.running);

  // Virtuele COM-poort
  const v = appState.virtualCom;
  const vs = $('#vcom-state');
  const actions = $('#vcom-actions');
  actions.innerHTML = '';
  vs.className = 'state';
  if (!s.virtualCom) vs.textContent = '';
  else if (v.status === 'nodriver') {
    vs.textContent = 'Hiervoor is eenmalig de virtuele USB-driver nodig (gratis, ondertekend door Microsoft). Windows vraagt daarbij om toestemming van een beheerder; daarna werkt alles zonder.';
    vs.classList.add('warn');
    const b = el('button', { type: 'button', className: 'btn primary', disabled: driverBusy }, driverBusy ? 'Bezig met installeren…' : 'Driver installeren');
    b.addEventListener('click', () => { driverBusy = true; renderApp(); post({ type: 'installDriver' }); });
    actions.append(b);
    const r = el('button', { type: 'button', className: 'btn ghost' }, 'Opnieuw zoeken');
    r.addEventListener('click', () => post({ type: 'retryVirtualCom' }));
    actions.append(r);
  } else if (v.status === 'open') {
    vs.innerHTML = '';
    vs.append(el('b', {}, v.port), document.createTextNode(' · in gebruik door een programma · ' + v.baud + ' baud'));
    vs.classList.add('ok');
  } else if (v.status === 'ready') {
    vs.innerHTML = '';
    vs.append(el('b', {}, v.port), document.createTextNode(' · klaar. Open deze poort in je programma.'));
    vs.classList.add('ok');
  } else if (v.status === 'starting' || v.status === 'attaching') {
    vs.textContent = 'COM-poort wordt aangemaakt…';
  } else if (v.status === 'error') {
    vs.textContent = 'Lukt nog niet: ' + (v.error || 'onbekende fout') + '. Na een nieuwe installatie van de driver is soms een herstart nodig.';
    vs.classList.add('warn');
    const r = el('button', { type: 'button', className: 'btn ghost' }, 'Opnieuw proberen');
    r.addEventListener('click', () => post({ type: 'retryVirtualCom' }));
    actions.append(r);
  }

  // Overige
  const clients = (n) => (n === 1 ? '1 programma verbonden' : n + ' programma\'s verbonden');
  $('#tcp-state').textContent = !s.tcp ? '' : appState.tcp.error || clients(appState.tcp.clients);
  $('#tcp-state').className = 'state' + (appState.tcp.error ? ' warn' : '');
  $('#ws-state').textContent = !s.ws ? '' : appState.ws.error || clients(appState.ws.clients);
  $('#ws-state').className = 'state' + (appState.ws.error ? ' warn' : '');
  $('#serial-state').textContent = !s.serial ? '' : appState.serial.error || (appState.serial.open ? s.serialPort + ' is open' : '');
  $('#serial-state').className = 'state' + (appState.serial.error ? ' warn' : '');

  // Geschiedenis
  const labels = { virtualCom: 'virtuele COM', serial: 'COM', keyboard: 'toetsenbord', tcp: 'TCP', ws: 'WebSocket' };
  const list = $('#history');
  list.innerHTML = '';
  for (const h of appState.history) {
    const li = el('li');
    li.append(el('span', { className: 'time' }, h.time));
    li.append(el('span', { className: 'value mono' }, h.value.replace(/\x1d/g, '⟨GS⟩')));
    const res = Object.entries(h.result || {});
    const tags = el('span', { className: 'tags' });
    if (!res.length) tags.append(el('span', { className: 'tag bad' }, 'geen uitvoer aan'));
    for (const [k, ok] of res) tags.append(el('span', { className: 'tag ' + (ok ? 'good' : 'bad'), title: ok ? 'Verstuurd' : 'Niet verstuurd' }, labels[k] || k));
    li.append(tags);
    list.append(li);
  }
  $('#history-empty').hidden = appState.history.length > 0;
  $('#log').textContent = appState.log.join('\n');
  $('#version').textContent = 'Versie ' + appState.version;
}

let toastTimer = 0;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}

// ---------------- Start ----------------

for (const e of inputs()) {
  const ev = e.type === 'checkbox' || e.tagName === 'SELECT' ? 'change' : 'change';
  e.addEventListener(ev, pushSettings);
}
$('#btn-start').addEventListener('click', () => startPairing(false));
$('#link-server').addEventListener('change', (e) => startPairing(e.target.checked));
$('#btn-server').addEventListener('click', () => {
  if (confirm('Opnieuw koppelen via een server? Je scant daarna met je telefoon een nieuwe koppelcode.')) startPairing(true);
});
$('#btn-retry').addEventListener('click', connect);
$('#btn-new').addEventListener('click', () => {
  if (confirm('Een andere telefoon koppelen? De huidige telefoon wordt dan vergeten.')) startPairing(state && state.server);
});
$('#btn-forget').addEventListener('click', () => {
  if (confirm('Ontkoppelen? Je moet daarna opnieuw de koppelcode scannen.')) forget();
});
$('#btn-hide').addEventListener('click', () => post({ type: 'hide' }));
$('#btn-test').addEventListener('click', async () => {
  const r = await sendToHost('QRKLUIS-TEST-' + String(Date.now()).slice(-6), 'qr');
  if (r && !Object.keys(r).length) toast('Zet eerst rechts een uitvoer aan.');
});
$('#ws-test').addEventListener('click', (e) => {
  e.preventDefault();
  if (appState) post({ type: 'open', url: 'http://127.0.0.1:' + appState.settings.wsPort + '/' });
});
window.addEventListener('online', () => { if (state && (status === 'offline' || status === 'error')) connect(); });
window.addEventListener('offline', () => { if (state && status !== 'connected') setStatus('offline'); });

renderLink();
if (state) connect();
else startPairing(); // meteen een koppelcode tonen
post({ type: 'ready' });
