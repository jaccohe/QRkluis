// Eind-tot-eind test van het koppelen: de echte QRkluis-webapp (als telefoon) koppelt met de
// pagina van QRkluis Ontvanger (als computer) en stuurt scans. De Nostr-relays worden nagebootst
// en het Windows-programma ook (window.chrome.webview), zodat dit in een gewone browser draait.
//
// Gebruik: node test_pairing.mjs [--server] <map met de webapp> <map met de ontvanger-webpagina> [screenshotmap]
//
// Met --server wordt WebRTC geblokkeerd, zoals op een kantoornetwerk, en loopt alles via een server (js/relay.js).
import { createRequire } from 'module';
import http from 'http';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const viaServer = process.argv.includes('--server');
const [appDir, webDir, shotDir] = process.argv.slice(2).filter((a) => a !== '--server');
let failures = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FOUT ') + msg); if (!ok) failures++; };

// ---------- Statische server: / = webapp, /ontvanger/ = ontvanger ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  let root = appDir;
  if (url.startsWith('/ontvanger/')) { root = webDir; url = url.slice('/ontvanger'.length); }
  if (url.endsWith('/')) url += 'index.html';
  const file = path.join(root, url);
  if (!file.startsWith(path.resolve(root)) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://localhost:' + server.address().port;

// ---------- Nagebootste Nostr-relay (gedeeld door beide browsers) ----------
const subs = new Set(); // {ws, id, filters}
const traffic = []; // alles wat een relay te zien krijgt
let dropNext = 0; // zoveel berichten kwijtraken
function matches(ev, f) {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.ids && !f.ids.includes(ev.id)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.since && ev.created_at < f.since) return false;
  for (const k of Object.keys(f)) {
    if (k[0] !== '#') continue;
    const vals = ev.tags.filter((t) => t[0] === k.slice(1)).map((t) => t[1]);
    if (!f[k].some((v) => vals.includes(v))) return false;
  }
  return true;
}
async function mockRelay(context) {
  // De firewall van kantoor: geen WebRTC.
  if (viaServer) await context.addInitScript(() => { delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection; });
  await context.routeWebSocket(/^wss:\/\//, (ws) => {
    ws.onMessage((raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m[0] === 'REQ') {
        for (const s of [...subs]) if (s.ws === ws && s.id === m[1]) subs.delete(s);
        subs.add({ ws, id: m[1], filters: m.slice(2) });
        ws.send(JSON.stringify(['EOSE', m[1]]));
      } else if (m[0] === 'CLOSE') {
        for (const s of [...subs]) if (s.ws === ws && s.id === m[1]) subs.delete(s);
      } else if (m[0] === 'EVENT') {
        const ev = m[1];
        traffic.push(raw);
        if (dropNext > 0) { dropNext--; return; }
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
        for (const s of subs) if (s.filters.some((f) => matches(ev, f))) { try { s.ws.send(JSON.stringify(['EVENT', s.id, ev])); } catch {} }
      }
    });
    ws.onClose(() => { for (const s of [...subs]) if (s.ws === ws) subs.delete(s); });
  });
}

// ---------- Nagebootst Windows-programma ----------
const hostScript = () => {
  window.__sent = [];
  window.__result = { virtualCom: true, keyboard: false };
  const listeners = [];
  const emit = (data) => listeners.forEach((f) => f({ data }));
  const state = {
    type: 'state', version: '1.0.0',
    settings: { virtualCom: true, usbipPort: 3247, serial: false, serialPort: '', serialBaud: 9600, keyboard: true, keyboardSlow: false,
      tcp: true, tcpPort: 9100, ws: true, wsPort: 9101, wsAnyOrigin: false, wsOrigins: '', network: false,
      prefix: '', suffix: 'crlf', encoding: 'utf8', autostart: false, startHidden: false, trayHintShown: false },
    ports: ['COM1', 'COM7'],
    virtualCom: { status: 'open', port: 'COM7', baud: 9600, error: '', installer: true },
    serial: { open: false, error: '' }, tcp: { running: true, clients: 1, error: '' }, ws: { running: true, clients: 0, error: '' },
    history: [], log: ['18:40:01  Virtuele USB-poort ingeplugd', '18:40:02  Virtuele COM-poort: COM7'],
  };
  window.__state = state;
  window.chrome = { webview: {
    addEventListener: (t, f) => listeners.push(f),
    postMessage: (m) => {
      window.__sent.push(m);
      if (m.type === 'ready') setTimeout(() => emit(state), 0);
      if (m.type === 'settings') { state.settings = m.settings; setTimeout(() => emit(state), 0); }
      if (m.type === 'scan') setTimeout(() => {
        const result = window.__result;
        state.history.unshift({ value: m.value, format: m.format, time: new Date().toTimeString().slice(0, 8), result });
        emit({ type: 'sent', id: m.id, result });
        emit(state);
      }, 20);
    },
  } };
};

const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
try {
  const pcCtx = await browser.newContext({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 });
  const phoneCtx = await browser.newContext({ viewport: { width: 400, height: 800 } });
  await mockRelay(pcCtx);
  await mockRelay(phoneCtx);
  await pcCtx.addInitScript(hostScript);

  const pc = await pcCtx.newPage();
  const errors = [];
  pc.on('pageerror', (e) => errors.push(e.message));
  await pc.goto(base + '/ontvanger/index.html');
  await pc.waitForSelector('#qr svg', { timeout: 15000 });
  if (viaServer) {
    await pc.check('#link-server');
    await pc.waitForFunction(() => document.querySelector('#qr').dataset.code.endsWith(':server'));
  }
  const code = await pc.evaluate(() => document.querySelector('#qr').dataset.code);
  check(/^QRKLUIS:KOPPEL:1:[A-Za-z0-9_-]{16,64}:[A-Za-z0-9_-]{16,64}(:server)?$/.test(code) && code.endsWith(':server') === viaServer, 'ontvanger toont koppelcode');
  await pc.waitForSelector('#vcom-state.ok', { timeout: 5000 }).catch(() => {});
  check((await pc.textContent('#vcom-state')).startsWith('COM7'), 'status virtuele COM-poort zichtbaar');
  if (shotDir) await pc.screenshot({ path: path.join(shotDir, 'ontvanger-koppelen.png') });

  const phone = await phoneCtx.newPage();
  await phone.goto(base + '/index.html');
  await phone.waitForFunction(() => window.Link && window.Link.pairWithCode);
  const asked = [];
  let answer = false;
  phone.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
  if (viaServer) {
    const paired = await phone.evaluate((c) => window.Link.pairWithCode(c), code);
    check(paired === false && !(await phone.evaluate(() => localStorage.getItem('qrkluis-koppeling'))) && asked.length === 1, 'telefoon vraagt eerst akkoord; zonder akkoord geen koppeling');
    answer = true;
  }
  await phone.evaluate((c) => window.Link.pairWithCode(c), code);
  await phone.waitForFunction(() => window.Link.canSend(), null, { timeout: 30000 });
  check(true, 'telefoon verbonden met ontvanger');
  check(asked.length === (viaServer ? 2 : 0), 'vraag om akkoord alleen bij koppelen via een server');
  const label = await phone.textContent('#link-status');
  check(label.includes('via server') === viaServer, 'telefoon toont hoe de verbinding loopt: ' + label);
  await pc.waitForSelector('#link-status.connected', { timeout: 15000 });
  check(true, 'ontvanger ziet telefoon');
  const pcCheck = await pc.textContent('#link-check-code');
  const phoneCheck = await phone.textContent('#link-check-code');
  check(pcCheck && pcCheck === phoneCheck, 'controlecode gelijk (' + pcCheck + ')');

  const value = '(01)0871234567890\x1d10ABC';
  const ok = await phone.evaluate((v) => window.Link.send(v, 'datamatrix'), value);
  check(ok === true, 'telefoon krijgt bevestiging');
  const sent = await pc.evaluate(() => window.__sent.filter((m) => m.type === 'scan'));
  check(sent.length === 1 && sent[0].value === value && sent[0].format === 'datamatrix', 'scan doorgegeven aan programma (met GS, Data Matrix)');

  await pc.evaluate(() => { window.__result = { virtualCom: false }; });
  const bad = await phone.evaluate(() => window.Link.send('XYZ', 'qr'));
  check(bad === false, 'telefoon hoort het als geen uitvoer lukte');
  await pc.evaluate(() => { window.__result = { virtualCom: true, tcp: true }; });
  await phone.evaluate(() => window.Link.send('https://example.org/product/123', 'qr'));

  if (viaServer) {
    // Raakt een bericht kwijt, dan komt de scan toch aan, en precies één keer.
    const relays = await phone.evaluate(async () => (await import('./js/relay.js')).RELAYS.length);
    for (const [skip, name] of [[0, 'VERZOEK-KWIJT'], [relays, 'ANTWOORD-KWIJT']]) {
      const start = traffic.length;
      if (!skip) dropNext = relays;
      const sending = phone.evaluate((v) => window.Link.send(v, 'qr'), name);
      if (skip) { while (traffic.length < start + skip) await new Promise((r) => setTimeout(r, 1)); dropNext = relays; }
      const arrived = await sending;
      const times = await pc.evaluate((v) => window.__sent.filter((m) => m.type === 'scan' && m.value === v).length, name);
      check(arrived === true && times === 1, name + ': scan komt precies één keer aan (' + times + ')');
    }
    const all = traffic.join('\n');
    const secrets = [...code.split(':').slice(3, 5), 'example.org', '0871234567890', 'KWIJT'];
    const readable = traffic.map((t) => { try { return Buffer.from(JSON.parse(t)[1].content, 'base64url').toString('latin1'); } catch { return ''; } }).join('\n');
    check(traffic.length > 0 && !secrets.some((x) => all.includes(x) || readable.includes(x)), 'relay ziet geen scans, kamernaam of wachtwoord');
  }

  // Instellingen gaan naar het programma
  await pc.selectOption('select[data-set="suffix"]', 'tab');
  const set = await pc.evaluate(() => window.__sent.filter((m) => m.type === 'settings').pop());
  check(set && set.settings.suffix === 'tab' && set.settings.tcpPort === 9100, 'instelling eindteken doorgegeven');

  // Na herladen opnieuw verbinden zonder nieuwe code
  await pc.reload();
  await pc.waitForSelector('#link-status.connected', { timeout: 30000 });
  check(!(await pc.isVisible('#qr svg')), 'na herstart: automatisch weer verbonden, geen nieuwe code');
  await phone.waitForFunction(() => window.Link.canSend(), null, { timeout: 30000 });
  const ok2 = await phone.evaluate(() => window.Link.send('NA-HERSTART', 'qr'));
  check(ok2 === true, 'scan na herstart komt aan');
  await pc.waitForTimeout(300);
  if (shotDir) await pc.screenshot({ path: path.join(shotDir, 'ontvanger-verbonden.png') });

  // Een tweede telefoon met dezelfde code wordt geweigerd
  const intruderCtx = await browser.newContext();
  await mockRelay(intruderCtx);
  const intruder = await intruderCtx.newPage();
  await intruder.goto(base + '/index.html');
  intruder.on('dialog', (d) => d.accept());
  await intruder.waitForFunction(() => window.Link && window.Link.pairWithCode);
  await intruder.evaluate((c) => window.Link.pairWithCode(c), code);
  await intruder.waitForTimeout(6000);
  const intruderOk = await intruder.evaluate(() => window.Link.canSend() && window.Link.send('INDRINGER', 'qr'));
  const got = await pc.evaluate(() => window.__sent.some((m) => m.type === 'scan' && m.value === 'INDRINGER'));
  check(intruderOk !== true && !got, 'ander apparaat met dezelfde code kan geen scans sturen');
  check(await phone.evaluate(() => window.Link.send('NOG-STEEDS', 'qr')), 'eigen telefoon blijft werken');

  check(errors.length === 0, 'geen JavaScript-fouten' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  await browser.close();
  server.close();
}
console.log(failures + ' fout(en)');
process.exit(failures ? 1 : 0);
