// Koppelen: scans van de telefoon rechtstreeks naar QRkluis op de computer sturen.
//
// Werkt met Trystero (WebRTC). Het eerste contact loopt via openbare Nostr-relays;
// dat verzoek is versleuteld met het wachtwoord uit de koppelcode. Daarna gaan de
// scans versleuteld rechtstreeks tussen de twee apparaten. Trystero wordt pas
// geladen als je koppelt, zodat de rest van de app gewoon offline werkt.
//
// Blokkeert het netwerk WebRTC (zoals op veel kantoren), dan kan de computer kiezen voor
// "via een server": de scans gaan dan versleuteld langs openbare relays (js/relay.js). Die
// keuze hoort bij de koppeling en staat in de koppelcode, en de telefoon vraagt eerst om
// akkoord. Er wordt nooit vanzelf overgeschakeld.
//
// De koppelcode (een QR op de computer) bevat een willekeurige kamernaam en een
// willekeurig wachtwoord. Het eerste apparaat dat binnenkomt wordt onthouden; elk
// ander apparaat wordt daarna genegeerd, ook als het de code kent.
(function () {
  'use strict';

  const PREFIX = 'QRKLUIS:KOPPEL:1:';
  const STORE_KEY = 'qrkluis-koppeling';
  const APP_ID = 'qrkluis.jaccohe.github.io';
  const MAX_BYTES = 200000;
  const SEND_TIMEOUT = 8000;

  const $ = (sel) => document.querySelector(sel);

  let hooks = { onReceive() {}, toast() {}, onChange() {} };
  let room = null;
  let scanAction = null;
  let helloAction = null;
  let peerId = null;       // tabblad van het gekoppelde apparaat dat nu verbonden is
  let status = 'off';      // off | offline | connecting | waiting | connected | error
  let errorText = '';
  let checkCode = '';
  let selfUserId = '';
  let joinSeq = 0;

  // ---------- Opslag ----------

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (s && s.v === 1 && (s.role === 'computer' || s.role === 'phone') && s.room && s.pass) return s;
    } catch (e) { /* kapot: negeren */ }
    return null;
  }
  let state = load();

  function save() {
    if (state) localStorage.setItem(STORE_KEY, JSON.stringify(state));
    else localStorage.removeItem(STORE_KEY);
  }

  // ---------- Koppelcode ----------

  function randomToken(bytes) {
    const a = crypto.getRandomValues(new Uint8Array(bytes));
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function isPairCode(str) {
    return typeof str === 'string' && str.startsWith(PREFIX);
  }

  function parsePairCode(str) {
    if (!isPairCode(str)) return null;
    const [roomName, pass, via] = str.slice(PREFIX.length).trim().split(':');
    const ok = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(s);
    return ok(roomName) && ok(pass) ? { room: roomName, pass, server: via === 'server' } : null;
  }

  function pairCode() {
    return state ? PREFIX + state.room + ':' + state.pass + (state.server ? ':server' : '') : '';
  }

  // Controlecode: zelfde zes cijfers op beide apparaten als ze echt met elkaar verbonden zijn.
  async function makeCheckCode(a, b) {
    const data = new TextEncoder().encode([a, b].sort().join('|'));
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    const n = ((h[0] << 16) | (h[1] << 8) | h[2]) % 1000000;
    const s = String(n).padStart(6, '0');
    return s.slice(0, 3) + ' ' + s.slice(3);
  }

  // ---------- Verbinding ----------

  function setStatus(s, err) {
    status = s;
    errorText = err || '';
    render();
    hooks.onChange();
  }

  // Rechtstreeks (Trystero) of via een server; beide geven hetzelfde soort kamer.
  async function loadJoin(server) {
    const file = server ? 'js/relay.js' : 'vendor/trystero.js';
    const lib = await import(new URL(file, document.baseURI).href);
    return server ? lib.joinRelay : lib.joinRoom;
  }

  async function connect() {
    if (!state) return;
    await disconnect();
    if (!navigator.onLine) { setStatus('offline'); return; }
    const seq = ++joinSeq;
    setStatus('connecting');
    try {
      const joinRoom = await loadJoin(state.server);
      if (seq !== joinSeq || !state) return;
      // Geen maxUsers: anders kan een ander apparaat met de koppelcode de plek bezet houden.
      // Onbekende apparaten worden hieronder zelf geweigerd en genegeerd.
      room = joinRoom({ appId: APP_ID, password: state.pass }, state.room);
      scanAction = room.makeAction('scan', { kind: 'request' });
      helloAction = room.makeAction('hello');
      const thisRoom = room;

      // De computer meldt een onbekend apparaat dat het niet welkom is.
      helloAction.onReceive((ctx) => ctx.byteLength <= 1000);
      helloAction.onMessage((data, ctx) => {
        if (!state || room !== thisRoom || state.role !== 'phone') return;
        if (state.peer && ctx.userId !== state.peer) return; // alleen de eigen computer
        if (data && data.rejected) {
          state.active = false;
          save();
          disconnect().then(() => setStatus('error', 'Deze computer is al aan een ander apparaat gekoppeld. Maak op de computer een nieuwe koppelcode.'));
        }
      });

      // Alleen berichten van het gekoppelde apparaat, en niet te groot.
      scanAction.onReceive((ctx) => !!state && ctx.userId === state.peer && ctx.byteLength <= MAX_BYTES);
      scanAction.onRequest((data, ctx) => {
        if (!state || state.role !== 'computer' || ctx.userId !== state.peer) return { ok: false };
        if (!data || typeof data.value !== 'string' || !data.value) return { ok: false };
        const format = data.format === 'datamatrix' ? 'datamatrix' : 'qr';
        hooks.onReceive(data.value, format);
        return { ok: true };
      });

      room.onPeerJoin(async ({ peerId: id, userId }) => {
        if (!selfUserId) selfUserId = (await thisRoom.getSelf()).userId;
        if (!state || room !== thisRoom || userId === selfUserId) return;
        if (!state.peer) {
          state.peer = userId;
          save();
        }
        if (userId !== state.peer) {
          // Onbekend apparaat: weigeren en verder negeren.
          if (state.role === 'computer') helloAction.send({ rejected: true }, { target: id }).catch(() => {});
          return;
        }
        peerId = id;
        checkCode = await makeCheckCode(selfUserId, userId);
        setStatus('connected');
        hooks.toast(state.role === 'computer' ? 'Telefoon verbonden' : 'Verbonden met je computer');
      });
      room.onPeerLeave(({ peerId: id }) => {
        if (id !== peerId) return;
        peerId = null;
        setStatus('waiting');
      });
      room.onError((err) => {
        if (err.code === 'relay-failed') setStatus('error', 'Geen contact met de koppelservers. Controleer je internetverbinding; op kantoor kan de firewall ze ook blokkeren.');
        else if (err.code === 'peer-connect-failed' && status !== 'connected') setStatus('error', 'Een directe verbinding lukt niet op dit netwerk. ' + (state && state.role === 'computer' ? 'Kies hieronder Koppelen via een server.' : 'Kies op de computer Koppelen via een server en scan de nieuwe code.'));
      });

      const self = await room.getSelf();
      if (seq !== joinSeq) return;
      selfUserId = self.userId;
      if (status === 'connecting') setStatus('waiting');
    } catch (e) {
      if (seq === joinSeq) setStatus('error', 'Koppelen kon niet worden gestart in deze browser.');
    }
  }

  async function disconnect() {
    joinSeq++;
    const r = room;
    room = null;
    scanAction = null;
    helloAction = null;
    peerId = null;
    checkCode = '';
    if (r) { try { await r.leave(); } catch (e) { /* al weg */ } }
    status = 'off';
  }

  // ---------- Acties ----------

  async function startComputer(server) {
    state = { v: 1, role: 'computer', server: !!server, room: randomToken(16), pass: randomToken(24), peer: null, active: true, copy: false, at: Date.now() };
    save();
    await connect();
  }

  async function pairWithCode(code) {
    const p = parsePairCode(code);
    if (!p) { hooks.toast('Ongeldige koppelcode'); return false; }
    if (p.server && !confirm('Deze koppeling loopt via openbare servers op internet, omdat de computer geen directe verbinding kan maken. Je scans gaan versleuteld; de servers kunnen ze niet lezen. Gebruik je dit voor je werk, controleer dan of dat mag.\n\nKoppelen via een server?')) return false;
    state = { v: 1, role: 'phone', server: p.server, room: p.room, pass: p.pass, peer: null, active: true, auto: true, at: Date.now() };
    save();
    open();
    await connect();
    return true;
  }

  async function forget() {
    await disconnect();
    state = null;
    save();
    render();
    hooks.onChange();
  }

  async function setActive(on) {
    if (!state) return;
    state.active = on;
    save();
    if (on) await connect();
    else { await disconnect(); setStatus('off'); }
  }

  function isPhone() { return !!state && state.role === 'phone'; }
  function canSend() { return isPhone() && status === 'connected' && !!peerId; }
  function autoSend() { return isPhone() && state.auto !== false; }
  function autoCopy() { return !!state && state.role === 'computer' && !!state.copy; }

  async function send(value, format) {
    if (!canSend() || !scanAction) return false;
    try {
      const res = await scanAction.request({ v: 1, value, format: format || 'qr' }, { target: peerId, timeoutMs: SEND_TIMEOUT });
      return !!(res && res.ok);
    } catch (e) {
      return false;
    }
  }

  // ---------- Venster ----------

  const dlg = $('#link');

  function statusLabel() {
    const other = state && state.role === 'computer' ? 'telefoon' : 'computer';
    switch (status) {
      case 'connected': return 'Verbonden met je ' + other + (state && state.server ? ' (via server)' : '');
      case 'connecting': return 'Verbinden…';
      case 'waiting': return state && !state.peer && state.role === 'computer' ? 'Wacht tot je telefoon de code scant…' : 'Wacht op je ' + other + '…';
      case 'offline': return 'Geen internet';
      case 'error': return errorText || 'Verbinding mislukt';
      default: return 'Niet verbonden';
    }
  }

  function render() {
    // Knop in de bovenbalk
    const btn = $('#btn-link');
    btn.classList.toggle('on', status === 'connected');
    btn.classList.toggle('wait', !!state && status !== 'connected' && status !== 'off');
    btn.setAttribute('aria-label', state ? 'Koppelen: ' + statusLabel() : 'Telefoon en computer koppelen');

    // Balk op het scanscherm
    const bar = $('#link-bar');
    bar.hidden = !state;
    if (state) {
      bar.className = 'link-bar ' + status;
      $('#link-bar-text').textContent = statusLabel() +
        (status === 'connected' && isPhone() ? (autoSend() ? ' · scans gaan direct door' : ' · tik op Naar computer') : '');
    }

    if (!dlg) return;
    $('#link-none').hidden = !!state;
    const pairing = !!state && state.role === 'computer' && !state.peer;
    $('#link-pair').hidden = !pairing;
    $('#link-server').checked = pairing && !!state.server;
    $('#link-state').hidden = !state;
    if (pairing && $('#link-qr').dataset.code !== pairCode()) {
      $('#link-qr').innerHTML = QR.toSvg(pairCode(), 'M', 'qr');
      $('#link-qr').dataset.code = pairCode();
    }
    if (!state) return;
    $('#link-role').textContent = state.role === 'computer'
      ? 'Dit apparaat ontvangt scans van je telefoon.'
      : 'Dit apparaat stuurt scans naar je computer.';
    $('#link-via').textContent = state.server
      ? 'De scans gaan versleuteld via openbare servers.'
      : 'De scans gaan versleuteld rechtstreeks tussen je apparaten.';
    const st = $('#link-status');
    st.textContent = statusLabel();
    st.className = 'link-status ' + status;
    $('#link-check').hidden = status !== 'connected' || !checkCode;
    $('#link-check-code').textContent = checkCode;
    $('#link-auto-wrap').hidden = !isPhone();
    $('#link-auto').checked = autoSend();
    $('#link-copy-wrap').hidden = state.role !== 'computer';
    $('#link-copy').checked = !!state.copy;
    $('#btn-link-toggle').textContent = state.active ? 'Verbinding verbreken' : 'Verbinden';
    $('#btn-link-retry').hidden = !state.active || !(status === 'error' || status === 'offline');
    // Al gekoppeld, maar lukt het hier niet (bijv. op kantoor)? Dan opnieuw koppelen via een server.
    $('#btn-link-server').hidden = state.role !== 'computer' || state.server || !state.peer || !state.active || status === 'connected';
    $('#btn-link-new').hidden = state.role !== 'computer' || !state.peer;
  }

  // ---------- Verbinding testen ----------

  let netText = '';
  async function testNet() {
    const btn = $('#btn-net-test'), rows = $('#net-rows'), advice = $('#net-advice');
    btn.disabled = true;
    rows.textContent = '';
    advice.textContent = 'Bezig met testen, dit duurt hooguit tien seconden…';
    $('#btn-net-copy').hidden = true;
    $('#net-result').hidden = false;
    try {
      const { testNetwork } = await import(new URL('js/nettest.js', document.baseURI).href);
      const res = await testNetwork();
      for (const r of res.rows) {
        const li = document.createElement('li');
        li.className = r.ok ? 'ok' : 'bad';
        li.textContent = (r.ok ? '✓ ' : '✕ ') + r.label + ': ' + r.detail;
        rows.append(li);
      }
      advice.textContent = res.advice;
      netText = res.text;
      $('#btn-net-copy').hidden = false;
    } catch (e) {
      advice.textContent = 'Testen lukt niet in deze browser.';
    }
    btn.disabled = false;
  }

  function open() {
    render();
    if (!dlg.open) dlg.showModal();
  }

  function init(h) {
    hooks = Object.assign(hooks, h);
    $('#btn-link').addEventListener('click', open);
    $('#link-bar').addEventListener('click', open);
    $('#btn-link-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    $('#btn-net-test').addEventListener('click', testNet);
    $('#btn-net-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(netText); hooks.toast('Uitslag gekopieerd'); } catch (e) { hooks.toast('Kopiëren lukt niet'); }
    });
    $('#btn-link-computer').addEventListener('click', () => startComputer(false));
    $('#link-server').addEventListener('change', (e) => startComputer(e.target.checked));
    $('#btn-link-server').addEventListener('click', () => {
      if (confirm('Opnieuw koppelen via een server? Je scant daarna met je telefoon een nieuwe koppelcode.')) startComputer(true);
    });
    $('#btn-link-phone').addEventListener('click', () => { dlg.close(); hooks.scanPairCode(); });
    $('#btn-link-toggle').addEventListener('click', () => state && setActive(!state.active));
    $('#btn-link-retry').addEventListener('click', connect);
    $('#btn-link-forget').addEventListener('click', () => {
      if (confirm('Ontkoppelen? Je moet daarna opnieuw de koppelcode scannen.')) forget();
    });
    $('#btn-link-new').addEventListener('click', () => {
      if (confirm('Een andere telefoon koppelen? De huidige telefoon wordt dan vergeten.')) startComputer(state && state.server);
    });
    $('#link-auto').addEventListener('change', (e) => { if (state) { state.auto = e.target.checked; save(); render(); hooks.onChange(); } });
    $('#link-copy').addEventListener('change', (e) => { if (state) { state.copy = e.target.checked; save(); } });

    window.addEventListener('online', () => { if (state && state.active && (status === 'offline' || status === 'error')) connect(); });
    window.addEventListener('offline', () => { if (state && state.active && status !== 'connected') setStatus('offline'); });

    render();
    // Was er al gekoppeld en stond de verbinding aan? Dan opnieuw verbinden.
    if (state && state.active) connect();
  }

  window.Link = {
    init, open, isPairCode, pairWithCode, send, canSend, autoSend, autoCopy, isPhone,
    get dialog() { return dlg; },
  };
})();
