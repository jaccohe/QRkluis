// Probeert de echte relays: twee verzonnen apparaten koppelen via één relay tegelijk en sturen
// een verzonnen scan. Zo zie je welke relays uit js/relay.js nog werken. Nodig: Node 22 en internet.
//
// Gebruik: node test_live_relays.mjs [wss://andere-relay ...]
import { readFile } from 'fs/promises';

// js/relay.js is een module zonder package.json ernaast; laad hem daarom via een data-URL.
const root = new URL('../../', import.meta.url);
const url = (code) => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const lib = url(await readFile(new URL('vendor/secp256k1.js', root)));
const source = await readFile(new URL('js/relay.js', root), 'utf8');
const { joinRelay, RELAYS } = await import(url(source.replace("'../vendor/secp256k1.js'", JSON.stringify(lib))));

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const token = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');

async function attempt(relay) {
  const room = token(), password = token(), start = Date.now();
  const [pc, phone] = [0, 1].map(() => joinRelay({ password, relays: [relay], storage: memory() }, room));
  const value = 'TEST-' + 'x'.repeat(4000);
  pc.makeAction('scan').onRequest((d) => ({ ok: d.value === value }));
  const scan = phone.makeAction('scan');
  try {
    const peer = await new Promise((resolve, reject) => {
      phone.onPeerJoin(({ peerId }) => resolve(peerId));
      setTimeout(() => reject(new Error('geen contact')), 15000);
    });
    const joined = Date.now();
    const answer = await scan.request({ value }, { target: peer, timeoutMs: 8000 });
    return answer.ok ? `werkt (koppelen ${joined - start} ms, scan ${Date.now() - joined} ms)` : null;
  } catch (e) {
    return null;
  } finally {
    await Promise.all([pc.leave(), phone.leave()]);
  }
}

const list = process.argv.length > 2 ? process.argv.slice(2) : RELAYS;
const results = await Promise.all(list.map(attempt));
list.forEach((r, i) => console.log((results[i] ? 'ok   ' : 'FOUT ') + r + ' ' + (results[i] || 'werkt niet')));
const good = results.filter(Boolean).length;
console.log(`${good} van ${list.length} relays werken`);
process.exit(good >= 2 ? 0 : 1);
