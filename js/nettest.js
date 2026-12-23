// Verbinding testen: laat zien welke stap van het koppelen dit netwerk blokkeert.
// Er gaan geen scans of koppelgegevens mee, alleen lege testverzoeken.
import { RELAYS } from './relay.js';

// De relays die Trystero voor QRkluis kiest (volgt uit de appId in js/link.js en vendor/trystero.js).
const DIRECT_RELAYS = [
  'wss://yabu.me',
  'wss://relay.masize.com',
  'wss://nostr-pub.wellorder.net',
  'wss://relay.nostr.com',
  'wss://bucket.coracle.social',
];
const STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];
// Mogelijke andere servers, die QRkluis nu nog niet gebruikt.
const OTHER = [
  { name: 'ntfy.sh (poort 443)', health: 'https://ntfy.sh/v1/health' },
  { name: 'broker.emqx.io (poort 8084)', mqtt: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'broker.hivemq.com (poort 8884)', mqtt: 'wss://broker.hivemq.com:8884/mqtt' },
];
const TIMEOUT = 8000;

// Een relay telt pas mee als hij echt antwoord geeft: sommige firewalls laten de verbinding
// wel tot stand komen en houden daarna alles tegen.
function testSocket(url, protocol, first) {
  return new Promise((resolve) => {
    let ws;
    const done = (ok) => { clearTimeout(timer); try { ws.close(); } catch (e) { /* al dicht */ } resolve(ok); };
    const timer = setTimeout(() => done(false), TIMEOUT);
    try { ws = protocol ? new WebSocket(url, protocol) : new WebSocket(url); } catch (e) { done(false); return; }
    ws.onopen = () => { if (first) ws.send(first); else done(true); };
    ws.onmessage = () => done(true);
    ws.onerror = ws.onclose = () => done(false);
  });
}
const testRelay = (url) => testSocket(url, null, JSON.stringify(['REQ', 'test', { kinds: [21517], '#x': ['test'], limit: 1 }]));

async function testHealth(url) {
  try {
    const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) });
    return (await r.json()).healthy === true;
  } catch (e) { return false; }
}

// Lukt UDP naar buiten? Dan geeft de STUN-server ons openbare adres terug.
function testStun(url) {
  return new Promise((resolve) => {
    if (typeof RTCPeerConnection === 'undefined') { resolve(false); return; }
    const pc = new RTCPeerConnection({ iceServers: [{ urls: url }] });
    const done = (ok) => { clearTimeout(timer); pc.close(); resolve(ok); };
    const timer = setTimeout(() => done(false), TIMEOUT);
    pc.onicecandidate = (e) => { if (e.candidate && / typ srflx/.test(e.candidate.candidate)) done(true); };
    pc.createDataChannel('test');
    pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(() => done(false));
  });
}

export async function testNetwork() {
  const all = (list, f) => Promise.all(list.map(f));
  const [direct, server, stun, other] = await Promise.all([
    all(DIRECT_RELAYS, testRelay),
    all(RELAYS, testRelay),
    all(STUN, testStun),
    all(OTHER, (o) => (o.health ? testHealth(o.health) : testSocket(o.mqtt, 'mqtt'))),
  ]);
  const count = (a) => a.filter(Boolean).length;
  const short = (u) => u.replace(/^(wss:\/\/|stun:)/, '');
  const relayOk = count(direct) > 0, serverOk = count(server) > 0, udpOk = count(stun) > 0;

  let advice;
  if (relayOk && udpOk) advice = 'Dit netwerk houdt niets tegen dat we konden meten. Lukt koppelen toch niet, test dan ook op het andere apparaat, of kies Koppelen via een server.';
  else if (serverOk && !udpOk) advice = 'WebRTC (UDP) lijkt geblokkeerd, de servers niet. Kies op de computer Koppelen via een server.';
  else if (serverOk) advice = 'De servers voor een directe verbinding zijn geblokkeerd, die voor Koppelen via een server niet. Kies dat op de computer.';
  else if (relayOk) advice = 'De servers voor Koppelen via een server zijn geblokkeerd' + (udpOk ? '.' : ', en WebRTC (UDP) ook.') + ' Gebruik een ander netwerk, zoals de hotspot van je telefoon.';
  else advice = 'Dit netwerk blokkeert de Nostr-relays' + (udpOk ? ', maar WebRTC (UDP) niet.' : ' en WebRTC (UDP).') + ' Koppelen lukt hier nu niet. Gebruik een ander netwerk, zoals de hotspot van je telefoon.';

  const rows = [
    { label: 'Elkaar vinden (Nostr-relays, poort 443)', ok: relayOk, detail: `${count(direct)} van ${direct.length} bereikbaar` },
    { label: 'Directe verbinding (WebRTC, UDP)', ok: udpOk, detail: udpOk ? 'UDP naar buiten werkt' : 'geen antwoord' },
    { label: 'Koppelen via een server (poort 443)', ok: serverOk, detail: `${count(server)} van ${server.length} bereikbaar` },
    ...OTHER.map((o, i) => ({ label: 'Andere server: ' + o.name, ok: other[i], detail: (other[i] ? 'bereikbaar' : 'geen antwoord') + ', nog niet in gebruik' })),
  ];
  const lines = [
    'QRkluis verbindingstest',
    ...rows.map((r) => `${r.ok ? 'OK  ' : 'NEE '} ${r.label}: ${r.detail}`),
    ...[[DIRECT_RELAYS, direct], [RELAYS, server], [STUN, stun]].flatMap(([names, res]) => names.map((n, i) => `${res[i] ? 'ok ' : 'nee'} ${short(n)}`)),
    advice,
  ];
  return { rows, advice, text: lines.join('\n') };
}
