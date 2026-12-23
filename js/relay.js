// Koppelen via een server, voor netwerken waar WebRTC geblokkeerd is (zoals op kantoor).
//
// De berichten gaan over gewone beveiligde WebSockets (wss, poort 443) langs openbare
// Nostr-relays, als vluchtige berichten die relays niet horen te bewaren. Alles is
// versleuteld voordat het het apparaat verlaat:
//  - buitenkant: AES-256-GCM met een sleutel uit het wachtwoord van de koppelcode;
//  - binnenkant: AES-256-GCM met een sleutel die alleen deze twee apparaten kunnen maken
//    (ECDH P-256 met de vaste sleutels van beide apparaten, plus de sessienummers).
// Een relay ziet dus alleen dat er versleutelde berichten zijn, hoe groot ongeveer, wanneer,
// en de IP-adressen. Omdat het sessienummer elke keer nieuw is, heeft opnieuw afspelen van
// oude berichten geen zin.
//
// joinRelay() geeft hetzelfde soort kamer terug als joinRoom() van Trystero (alleen de delen
// die QRkluis gebruikt), zodat js/link.js en QRkluis Ontvanger met beide kunnen werken.
import { schnorr } from '../vendor/secp256k1.js';

// Beide apparaten gebruiken dezelfde lijst; één gezamenlijke bereikbare relay is genoeg.
export const RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.nostr.net',
  'wss://nostr-pub.wellorder.net',
  'wss://relay.ditto.pub',
  'wss://nostr.data.haus',
];

const KIND = 21517;              // 20000-29999: vluchtig, wordt niet bewaard
const KEY_STORE = 'qrkluis-server-sleutel';
const MAX_EVENT = 400000;
const PAD = 256;                 // lengte afronden, zodat de grootte weinig verraadt
const OPEN_TIMEOUT = 12000;      // zo lang geen enkele relay: foutmelding
const PING_AFTER = 25000;        // zo lang niets gehoord: vraag of de ander er nog is
const GONE_AFTER = 90000;        // zo lang niets gehoord: ander is weg
const RETRY_REQUEST = 2500;
const MAX_SESSIONS = 32;

const enc = new TextEncoder();
const dec = new TextDecoder();
const EC = { name: 'ECDH', namedCurve: 'P-256' };

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64(str) {
  return Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

// Een beperkte verzameling: de oudste gaan er vanzelf uit.
function remember(map, key, value, max) {
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}

async function hkdf(secret, salt, info) {
  const k = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode('qrkluis:' + info) }, k, 256));
}
const aesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(key, obj, aad) {
  const text = enc.encode(JSON.stringify(obj));
  const plain = new Uint8Array(Math.ceil((text.length + 1) / PAD) * PAD).fill(32); // spaties: JSON blijft geldig
  plain.set(text);
  const iv = random(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}
async function unseal(key, str, aad) {
  const raw = unb64(str);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: enc.encode(aad) }, key, raw.subarray(12));
  return JSON.parse(dec.decode(plain));
}

// De vaste sleutel van dit apparaat; de publieke helft is de userId.
async function loadIdentity(storage) {
  let jwk = null;
  try { jwk = JSON.parse(storage.getItem(KEY_STORE) || 'null'); } catch (e) { /* kapot: nieuwe maken */ }
  if (!jwk || !jwk.d) {
    const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']);
    jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    storage.setItem(KEY_STORE, JSON.stringify(jwk));
  }
  const privateKey = await crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveBits']);
  return { privateKey, userId: jwk.x + '.' + jwk.y };
}
function importPublic(userId) {
  const [x, y] = userId.split('.');
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y }, EC, false, []);
}

export function joinRelay({ password, relays = RELAYS, storage = localStorage }, roomName) {
  const sid = b64(random(16));   // sessienummer = peerId
  const signKey = random(32);    // wegwerpsleutel voor de relays, zegt niets over het apparaat
  const sessions = new Map();    // sid van de ander -> { userId, key, joined, seen }
  const actions = new Map();
  const waiting = new Map();     // verzoeknummer -> resolve
  const answered = new Map();    // verzoeknummer -> antwoord: een herhaald verzoek telt maar één keer
  const seenEvents = new Map();
  const sockets = [];
  const on = { join() {}, leave() {}, error() {} };
  let closed = false;
  let everOpen = false;
  let helloTimer = 0;
  let helloDelay = 2000;

  const ready = (async () => {
    const secret = enc.encode(password);
    const id = await loadIdentity(storage);
    return {
      ...id,
      topic: hex(await hkdf(secret, roomName, 'topic')),
      outer: await aesKey(await hkdf(secret, roomName, 'buitenkant')),
    };
  })();

  // ---------- Relays ----------

  function openSocket(url) {
    const s = { ws: null, open: false, delay: 1000, timer: 0 };
    sockets.push(s);
    const connect = () => {
      if (closed) return;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { return; }
      s.ws = ws;
      let done = false;
      const lost = () => {
        if (done) return;
        done = true;
        s.open = false;
        clearTimeout(slow);
        if (closed) return;
        s.timer = setTimeout(connect, s.delay);
        s.delay = Math.min(s.delay * 2, 60000);
      };
      // Sommige firewalls laten een verbinding eindeloos hangen.
      const slow = setTimeout(() => { try { ws.close(); } catch (e) { /* al dicht */ } lost(); }, 10000);
      ws.onopen = async () => {
        clearTimeout(slow);
        const { topic } = await ready;
        if (closed || done) return;
        s.open = everOpen = true;
        ws.send(JSON.stringify(['REQ', sid, { kinds: [KIND], '#x': [topic], limit: 10 }]));
        hello(s);
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string' || e.data.length > MAX_EVENT) return;
        let m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (!Array.isArray(m)) return;
        if (m[0] === 'EOSE') s.delay = 1000;
        // Afgesloten door de relay (bijv. te druk): later opnieuw proberen.
        else if (m[0] === 'CLOSED') ws.close();
        else if (m[0] === 'EVENT' && m[2]) receive(m[2]).catch(() => {});
      };
      ws.onclose = lost;
      ws.onerror = lost;
    };
    s.reconnect = () => {
      if (s.open || (s.ws && s.ws.readyState === 0)) return;
      clearTimeout(s.timer);
      s.delay = 1000;
      connect();
    };
    connect();
  }

  async function publish(envelope, only) {
    const { topic, outer } = await ready;
    const content = await seal(outer, envelope, topic);
    const pubkey = hex(schnorr.getPublicKey(signKey));
    const created = Math.floor(Date.now() / 1000);
    const tags = [['x', topic]];
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',
      enc.encode(JSON.stringify([0, pubkey, created, KIND, tags, content]))));
    const sig = hex(await schnorr.signAsync(hash, signKey));
    const msg = JSON.stringify(['EVENT', { id: hex(hash), pubkey, created_at: created, kind: KIND, tags, content, sig }]);
    for (const s of only ? [only] : sockets) {
      if (s.open) { try { s.ws.send(msg); } catch (e) { s.open = false; } }
    }
  }

  // ---------- Elkaar vinden ----------

  async function hello(only) {
    const { userId } = await ready;
    if (!closed) await publish({ u: userId, s: sid }, only);
  }

  // Zolang er niemand is: af en toe laten weten dat we er zijn, steeds iets minder vaak.
  function scheduleHello() {
    clearTimeout(helloTimer);
    if (closed) return;
    helloTimer = setTimeout(() => {
      if (![...sessions.values()].some((p) => p.joined)) hello().catch(() => {});
      helloDelay = Math.min(helloDelay * 1.6, 20000);
      scheduleHello();
    }, helloDelay);
  }

  function session(theirSid, theirUser) {
    let p = sessions.get(theirSid);
    if (p) return p.userId === theirUser ? p : null;
    if (sessions.size >= MAX_SESSIONS) {
      const old = [...sessions].find(([, v]) => !v.joined);
      if (!old) return null;
      sessions.delete(old[0]);
    }
    p = { userId: theirUser, joined: false, seen: 0, asked: 0 };
    p.key = (async () => {
      const { privateKey } = await ready;
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await importPublic(theirUser) }, privateKey, 256));
      return aesKey(await hkdf(shared, [sid, theirSid].sort().join('|'), 'binnenkant'));
    })();
    p.key.catch(() => sessions.delete(theirSid));
    sessions.set(theirSid, p);
    return p;
  }

  async function sendTo(theirSid, body) {
    const p = sessions.get(theirSid);
    if (!p || closed) return;
    const { userId } = await ready;
    const b = await seal(await p.key, body, sid + '>' + theirSid);
    await publish({ u: userId, s: sid, to: theirSid, b });
  }

  function gone(theirSid) {
    const p = sessions.get(theirSid);
    if (!p) return;
    sessions.delete(theirSid);
    if (p.joined) {
      helloDelay = 2000;
      scheduleHello();
      on.leave({ peerId: theirSid, userId: p.userId });
    }
  }

  async function receive(ev) {
    if (closed || ev.kind !== KIND || typeof ev.id !== 'string' || typeof ev.content !== 'string') return;
    const { topic, outer, userId } = await ready;
    // De handtekening van de relay-laag doet er niet toe: echtheid volgt uit de versleuteling.
    // Dubbele berichten (via meerdere relays) herkennen we aan de inhoud, niet aan het id.
    const mark = ev.content.slice(0, 48);
    if (seenEvents.has(mark)) return;
    const m = await unseal(outer, ev.content, topic);
    if (closed || seenEvents.has(mark)) return;
    remember(seenEvents, mark, true, 2000);
    if (typeof m.u !== 'string' || typeof m.s !== 'string' || m.s === sid || m.u === userId) return;
    if (m.to !== undefined && m.to !== sid) return;
    const p = session(m.s, m.u);
    if (!p) return;
    if (m.to === undefined) {
      // Iemand zoekt contact. Pas als hij een bericht met de gezamenlijke sleutel stuurt, is hij echt.
      if (Date.now() - p.asked > 1000) {
        p.asked = Date.now();
        await sendTo(m.s, { t: 'hi', r: true });
      }
      return;
    }
    const body = await unseal(await p.key, m.b, m.s + '>' + sid);
    if (closed || sessions.get(m.s) !== p) return;
    p.seen = Date.now();
    if (body.t === 'bye') { gone(m.s); return; }
    if (!p.joined) {
      p.joined = true;
      on.join({ peerId: m.s, userId: p.userId });
    }
    const ctx = { peerId: m.s, userId: p.userId, byteLength: m.b.length };
    if (body.t === 'hi') {
      if (body.r) await sendTo(m.s, { t: 'hi' });
    } else if (body.t === 'msg') {
      const a = actions.get(body.a);
      if (a && a.accept(ctx)) a.message(body.d, ctx);
    } else if (body.t === 'req') {
      const a = actions.get(body.a);
      if (!a || !a.accept(ctx)) return;
      const id = m.s + ':' + body.i;
      if (!answered.has(id)) remember(answered, id, Promise.resolve().then(() => a.request(body.d, ctx)), 500);
      await sendTo(m.s, { t: 'res', i: body.i, d: await answered.get(id) });
    } else if (body.t === 'res') {
      const w = waiting.get(m.s + ':' + body.i);
      if (w) w(body.d);
    }
  }

  // ---------- Bewaken ----------

  function check() {
    for (const [id, p] of sessions) {
      if (!p.joined) continue;
      const quiet = Date.now() - p.seen;
      if (quiet > GONE_AFTER) gone(id);
      else if (quiet > PING_AFTER) sendTo(id, { t: 'hi', r: true }).catch(() => {});
    }
  }
  const checkTimer = setInterval(check, 10000);
  const errorTimer = setTimeout(() => { if (!closed && !everOpen) on.error({ code: 'relay-failed' }); }, OPEN_TIMEOUT);

  // Telefoon weer aan of netwerk terug: meteen opnieuw verbinden in plaats van wachten.
  const doc = typeof document === 'undefined' ? null : document;
  function wake() {
    if (closed || (doc && doc.visibilityState !== 'visible')) return;
    for (const s of sockets) s.reconnect();
    for (const [id, p] of sessions) if (p.joined) sendTo(id, { t: 'hi', r: true }).catch(() => {});
    helloDelay = 2000;
    scheduleHello();
  }
  if (doc) {
    doc.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
  }

  ready.then(() => {
    if (closed) return;
    relays.forEach(openSocket);
    scheduleHello();
  }).catch(() => { if (!closed) on.error({ code: 'relay-failed' }); });

  // ---------- Zelfde vorm als een Trystero-kamer ----------

  return {
    makeAction(name) {
      const a = { accept: () => true, message() {}, request() {} };
      actions.set(name, a);
      return {
        onReceive(f) { a.accept = f; },
        onMessage(f) { a.message = f; },
        onRequest(f) { a.request = f; },
        send: (data, { target }) => sendTo(target, { t: 'msg', a: name, d: data }),
        request(data, { target, timeoutMs }) {
          const i = b64(random(12));
          const id = target + ':' + i;
          return new Promise((resolve, reject) => {
            const attempt = () => sendTo(target, { t: 'req', a: name, i, d: data }).catch(() => {});
            // Opnieuw sturen kan veilig: de ontvanger voert hetzelfde verzoek maar één keer uit.
            const again = setInterval(attempt, RETRY_REQUEST);
            const stop = () => { clearInterval(again); clearTimeout(limit); waiting.delete(id); };
            const limit = setTimeout(() => { stop(); reject(new Error('timeout')); }, timeoutMs);
            waiting.set(id, (d) => { stop(); resolve(d); });
            attempt();
          });
        },
      };
    },
    onPeerJoin(f) { on.join = f; },
    onPeerLeave(f) { on.leave = f; },
    onError(f) { on.error = f; },
    async getSelf() { return { userId: (await ready).userId, peerId: sid }; },
    async leave() {
      if (closed) return;
      const bye = [...sessions].filter(([, p]) => p.joined).map(([id]) => sendTo(id, { t: 'bye' }));
      await Promise.race([Promise.allSettled(bye), new Promise((r) => setTimeout(r, 500))]);
      closed = true;
      clearTimeout(helloTimer);
      clearTimeout(errorTimer);
      clearInterval(checkTimer);
      if (doc) {
        doc.removeEventListener('visibilitychange', wake);
        window.removeEventListener('online', wake);
      }
      for (const s of sockets) {
        clearTimeout(s.timer);
        if (s.ws) { try { s.ws.close(); } catch (e) { /* al dicht */ } }
      }
    },
  };
}
