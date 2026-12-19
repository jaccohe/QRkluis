// Uitpakken: herkent gecodeerde of gecomprimeerde inhoud (Base64, hex, Base45, URL-codering,
// gzip/deflate) en pakt die stap voor stap uit.
(function () {
  'use strict';

  const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

  const METHODS = [
    { id: 'base64', label: 'Base64' },
    { id: 'hex', label: 'Hex' },
    { id: 'base45', label: 'Base45' },
    { id: 'url', label: 'URL-codering (%20)' },
    { id: 'gzip', label: 'gzip' },
    { id: 'deflate', label: 'zlib/deflate' },
    { id: 'deflate-raw', label: 'deflate (zonder kop)' },
  ];

  // ---------- Tekst ↔ bytes ----------

  function bytesOf(str) { return new TextEncoder().encode(str); }

  // Geeft tekst terug als de bytes nette UTF-8-tekst zijn, anders null.
  function asText(bytes) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { return null; }
    if (!text.length) return null;
    let bad = 0;
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if ((c < 0x20 && ![0x09, 0x0a, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x04].includes(c)) || (c >= 0x7f && c < 0xa0) || c === 0xfffd) bad++;
    }
    return bad / text.length < 0.05 ? text : null;
  }

  // ---------- Decoderen ----------

  function fromBase64(str) {
    let s = str.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]+=*$/.test(s)) return null;
    s = s.replace(/=+$/, '');
    if (s.length % 4 === 1) return null;
    s += '='.repeat((4 - (s.length % 4)) % 4);
    try {
      const bin = atob(s);
      return Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } catch (e) { return null; }
  }

  function fromHex(str) {
    const s = str.replace(/[\s:]+/g, '');
    if (!/^(?:[0-9a-fA-F]{2})+$/.test(s)) return null;
    return Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16));
  }

  function fromBase45(str) {
    const s = str.replace(/^HC1:/, '');
    if (!s || s.length % 3 === 1) return null;
    const out = [];
    for (let i = 0; i < s.length; i += 3) {
      const c = Array.from(s.slice(i, i + 3), (ch) => B45.indexOf(ch));
      if (c.some((x) => x < 0)) return null;
      const n = c[0] + c[1] * 45 + (c.length === 3 ? c[2] * 2025 : 0);
      if (c.length === 3) {
        if (n > 0xffff) return null;
        out.push(n >> 8, n & 0xff);
      } else {
        if (n > 0xff) return null;
        out.push(n);
      }
    }
    return Uint8Array.from(out);
  }

  function fromUrl(str) {
    if (!/%[0-9A-Fa-f]{2}/.test(str)) return null;
    try { return decodeURIComponent(str.replace(/\+/g, ' ')); } catch (e) { return null; }
  }

  async function inflate(bytes, format) {
    if (typeof DecompressionStream === 'undefined') return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
      const buf = new Uint8Array(await new Response(stream).arrayBuffer());
      return buf.length ? buf : null;
    } catch (e) { return null; }
  }

  // Welke compressie past bij de eerste bytes?
  function compression(bytes) {
    if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return 'gzip';
    if (bytes.length > 2 && bytes[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(bytes[1])) return 'deflate';
    return '';
  }

  // Bytes verder uitpakken: compressie eraf, dan tekst of (binaire) bytes.
  async function finishBytes(bytes, steps) {
    const comp = compression(bytes);
    if (comp) {
      const out = await inflate(bytes, comp);
      if (!out) return null;
      return finishBytes(out, steps.concat(comp));
    }
    const text = asText(bytes);
    if (text !== null) return { steps, text };
    // Geen tekst: misschien rauwe deflate.
    const raw = await inflate(bytes, 'deflate-raw');
    if (raw && asText(raw) !== null) return { steps: steps.concat('deflate-raw'), text: asText(raw) };
    return { steps, bytes };
  }

  // Probeert één laag te decoderen. Alleen resultaten die echt iets opleveren tellen.
  async function peel(str) {
    const s = str.trim();
    if (s.length < 8) return null;

    const hc1 = /^HC1:/.test(s);
    if (hc1 || /^[0-9A-Z $%*+\-./:]+$/.test(s)) {
      const b = fromBase45(s);
      if (b && (hc1 || compression(b))) {
        const r = await finishBytes(b, [hc1 ? 'base45-hc1' : 'base45']);
        if (r) return r;
      }
    }
    // Alleen cijfers is bijna altijd een nummer, geen hex.
    if (/^[0-9a-fA-F\s:]+$/.test(s) && !/^[\d\s:]+$/.test(s) && s.replace(/[\s:]/g, '').length >= 8) {
      const b = fromHex(s);
      if (b) {
        const r = await finishBytes(b, ['hex']);
        if (r && (r.text !== undefined || r.steps.length > 1)) return r;
      }
    }
    if (s.length >= 12 && /^[A-Za-z0-9+/_\-\s]+={0,2}$/.test(s) && !/^\d+$/.test(s)) {
      const b = fromBase64(s);
      if (b && b.length >= 4) {
        const r = await finishBytes(b, ['base64']);
        // Zonder compressie alleen als het nette tekst is, anders is het vaak gewoon een woord.
        if (r && (r.steps.length > 1 || (r.text !== undefined && r.text.trim().length >= 3))) return r;
      }
    }
    const u = fromUrl(s);
    if (u !== null && u !== s) return { steps: ['url'], text: u };
    return null;
  }

  // Pakt laag voor laag uit (bijv. Base64 → gzip → Base64). Geeft null als er niets te decoderen is.
  async function auto(str) {
    let cur = String(str || '');
    let steps = [];
    let last = null;
    for (let i = 0; i < 5; i++) {
      const r = await peel(cur);
      if (!r) break;
      steps = steps.concat(r.steps);
      last = { steps, text: r.text, bytes: r.bytes };
      if (r.text === undefined) break;
      cur = r.text;
    }
    return last;
  }

  // Zelf gekozen methode, één stap.
  async function manual(str, method) {
    const s = String(str || '').trim();
    if (method === 'url') {
      const u = fromUrl(s);
      return u === null ? null : { steps: ['url'], text: u };
    }
    let bytes;
    if (method === 'base64') bytes = fromBase64(s);
    else if (method === 'hex') bytes = fromHex(s);
    else if (method === 'base45') bytes = fromBase45(s);
    else if (['gzip', 'deflate', 'deflate-raw'].includes(method)) {
      // Compressie op tekst: eerst Base64 of hex eraf als dat nodig is.
      const src = fromBase64(s) || fromHex(s) || bytesOf(s);
      const out = await inflate(src, method);
      if (!out) return null;
      const text = asText(out);
      return text !== null ? { steps: [method], text } : { steps: [method], bytes: out };
    }
    if (!bytes) return null;
    return finishBytes(bytes, [method]);
  }

  function stepLabel(id) {
    if (id === 'base45-hc1') return 'Base45 (HC1)';
    const m = METHODS.find((x) => x.id === id);
    return m ? m.label : id;
  }

  function hexOf(bytes, max) {
    const list = Array.from(bytes.slice(0, max || bytes.length), (b) => b.toString(16).padStart(2, '0').toUpperCase());
    return list.join(' ') + (max && bytes.length > max ? ' …' : '');
  }

  window.Unpack = { auto, manual, METHODS, stepLabel, hexOf, asText };
})();
