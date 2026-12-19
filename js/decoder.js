// Decoder: maakt de structuur in de inhoud van een code zichtbaar.
// Onzichtbare tekens tonen, splitsen op scheidingstekens, sleutel/waarde, GS1 en sjablonen.
(function () {
  'use strict';

  // Namen voor stuurtekens, zodat ze zichtbaar worden.
  const CONTROL_NAMES = {
    0x00: 'NUL', 0x04: 'EOT', 0x09: 'TAB', 0x0a: 'LF', 0x0d: 'CR',
    0x1c: 'FS', 0x1d: 'GS', 0x1e: 'RS', 0x1f: 'US', 0x7f: 'DEL',
  };

  // Tokens voor weergave: { text, ctrl } waarbij ctrl = naam van het stuurteken.
  function tokens(str) {
    const out = [];
    let buf = '';
    for (const ch of str) {
      const c = ch.codePointAt(0);
      if (c < 0x20 || c === 0x7f) {
        if (buf) { out.push({ text: buf }); buf = ''; }
        out.push({ text: ch, ctrl: CONTROL_NAMES[c] || ('0x' + c.toString(16).padStart(2, '0').toUpperCase()) });
        if (c === 0x0a) out.push({ text: '\n' });
      } else {
        buf += ch;
      }
    }
    if (buf) out.push({ text: buf });
    return out;
  }

  function hex(str) {
    return Array.from(new TextEncoder().encode(str), (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
  }

  // Scheidingstekens die we kennen, in volgorde van voorkeur bij gelijke stand.
  const SEPARATORS = [
    { id: 'gs', label: 'GS (stuurteken 0x1D)', value: '\x1d' },
    { id: 'rs', label: 'RS (stuurteken 0x1E)', value: '\x1e' },
    { id: 'us', label: 'US (stuurteken 0x1F)', value: '\x1f' },
    { id: 'fs', label: 'FS (stuurteken 0x1C)', value: '\x1c' },
    { id: 'pipe', label: '| (verticale streep)', value: '|' },
    { id: 'semi', label: '; (puntkomma)', value: ';' },
    { id: 'tab', label: 'Tab', value: '\t' },
    { id: 'nl', label: 'Nieuwe regel', value: '\n' },
    { id: 'comma', label: ', (komma)', value: ',' },
    { id: 'caret', label: '^ (dakje)', value: '^' },
    { id: 'tilde', label: '~ (tilde)', value: '~' },
    { id: 'hash', label: '# (hekje)', value: '#' },
    { id: 'star', label: '* (sterretje)', value: '*' },
    { id: 'slash', label: '/ (schuine streep)', value: '/' },
    { id: 'dash', label: '- (streepje)', value: '-' },
    { id: 'space', label: 'Spatie', value: ' ' },
  ];

  // Zet invoer als \x1D, \t, \n, \r, \s (spatie) en \\ om in de echte tekens.
  function unescapeSep(str) {
    return String(str || '').replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[tnrs\\])/g, (m, c) => {
      if (c[0] === 'x' || c[0] === 'u') return String.fromCharCode(parseInt(c.slice(1), 16));
      return { t: '\t', n: '\n', r: '\r', s: ' ', '\\': '\\' }[c];
    });
  }

  // Meerdere eigen scheidingstekens uit één tekstvak. Zonder spaties telt elk teken apart
  // ("|;#" = drie tekens). Met spaties is elk stuk één scheiding ("|| ;; ##").
  function parseSepList(str) {
    const raw = String(str || '').trim();
    if (!raw) return [];
    const parts = raw.includes(' ') ? raw.split(/\s+/).map(unescapeSep) : splitChars(raw);
    return Array.from(new Set(parts.filter(Boolean)));
  }

  function splitChars(raw) {
    const out = [];
    const re = /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[tnrs\\])|[\s\S]/gu;
    let m;
    while ((m = re.exec(raw))) out.push(m[1] ? unescapeSep(m[0]) : m[0]);
    return out;
  }

  function count(str, sep) {
    if (!sep) return 0;
    return str.split(sep).length - 1;
  }

  // Raadt het meest waarschijnlijke scheidingsteken. Stuurtekens en | ; tab winnen
  // bij een gelijke stand; '/', '-' en spatie tellen alleen als er niets beters is.
  function detectSeparator(str) {
    const text = str.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    if (/^(https?:\/\/|www\.)/i.test(text)) return null;
    const weak = new Set(['slash', 'dash', 'space']);
    let best = null;
    let bestN = 0;
    for (const s of SEPARATORS) {
      const n = count(text, s.value);
      if (n === 0) continue;
      if (weak.has(s.id) && best) continue;
      if (n > bestN || (best && weak.has(best.id) && !weak.has(s.id))) {
        best = s;
        bestN = n;
      }
    }
    return best;
  }

  // Splitst in velden; met kv ook in sleutel en waarde (bij het eerste kv-teken).
  function split(str, sep, kv) {
    const text = sep === '\n' ? str.replace(/\r\n/g, '\n') : str;
    const parts = sep ? text.split(sep) : [text];
    return parts.map((value, i) => {
      if (kv && value.includes(kv)) {
        const at = value.indexOf(kv);
        return { index: i, key: value.slice(0, at).trim(), value: value.slice(at + kv.length) };
      }
      return { index: i, key: '', value };
    });
  }

  // Splitst op meerdere scheidingstekens tegelijk. Onthoudt per veld welk teken erna kwam.
  function splitMulti(str, seps, kv) {
    const list = seps.filter(Boolean).sort((a, b) => b.length - a.length);
    const fields = [];
    let buf = '';
    let i = 0;
    while (i < str.length) {
      const hit = list.find((s) => str.startsWith(s, i));
      if (hit) {
        fields.push({ value: buf, after: hit });
        buf = '';
        i += hit.length;
      } else {
        buf += str[i];
        i++;
      }
    }
    fields.push({ value: buf, after: '' });
    return fields.map((f, idx) => {
      const out = kvSplit(f.value, kv);
      out.index = idx;
      out.after = f.after;
      return out;
    });
  }

  function kvSplit(value, kv) {
    if (kv && value.includes(kv)) {
      const at = value.indexOf(kv);
      return { key: value.slice(0, at).trim(), value: value.slice(at + kv.length) };
    }
    return { key: '', value };
  }

  // Scheidingsteken na veld i van een sjabloon (per veld, anders het standaardteken).
  function sepAt(t, i) {
    return (t.separators && t.separators[i]) || t.separator || '';
  }

  function hasPerFieldSeparators(t) {
    return !!(t.separators && t.separators.some((s) => s && s !== t.separator));
  }

  // Leest de inhoud veld voor veld volgens het sjabloon. Geeft null als het niet past.
  // Haalt het eindteken van het einde af. Geeft null als het er niet staat.
  function stripTerminator(str, end) {
    if (!end) return str;
    const text = str.replace(/[\r\n]+$/, (m) => (end.endsWith(m) ? m : ''));
    return text.endsWith(end) ? text.slice(0, -end.length) : null;
  }

  function splitTemplate(input, t) {
    const n = (t.fieldNames || []).length;
    if (!n) return null;
    const str = stripTerminator(input, t.terminator);
    if (str === null) return null;
    const fields = [];
    let pos = 0;
    for (let i = 0; i < n - 1; i++) {
      const sep = sepAt(t, i);
      if (!sep) return null;
      const at = str.indexOf(sep, pos);
      if (at === -1) return null;
      fields.push({ ...kvSplit(str.slice(pos, at), t.kv), index: i, after: sep });
      pos = at + sep.length;
    }
    const last = str.slice(pos);
    const used = new Set([t.separator, ...(t.separators || [])].filter(Boolean));
    for (const s of used) if (last.includes(s)) return null;
    fields.push({ ...kvSplit(last, t.kv), index: n - 1, after: '', end: t.terminator || '' });
    return fields;
  }

  // ---------- GS1 (Application Identifiers) ----------

  // [AI, naam, vaste lengte of null, maximale lengte, soort]
  const AI_LIST = [
    ['00', 'SSCC (verzendeenheid)', 18],
    ['01', 'GTIN (artikelnummer)', 14],
    ['02', 'GTIN van de inhoud', 14],
    ['10', 'Batch / lot', null, 20],
    ['11', 'Productiedatum', 6, 6, 'date'],
    ['12', 'Vervaldatum betaling', 6, 6, 'date'],
    ['13', 'Verpakdatum', 6, 6, 'date'],
    ['15', 'Tenminste houdbaar tot', 6, 6, 'date'],
    ['16', 'Verkopen voor', 6, 6, 'date'],
    ['17', 'Vervaldatum', 6, 6, 'date'],
    ['20', 'Variant', 2],
    ['21', 'Serienummer', null, 20],
    ['22', 'Consumentenvariant', null, 20],
    ['235', 'Serienummer derde partij', null, 28],
    ['240', 'Extra productcode', null, 30],
    ['241', 'Artikelnummer klant', null, 30],
    ['242', 'Maatwerk-variant', null, 6],
    ['250', 'Tweede serienummer', null, 30],
    ['251', 'Bronentiteit', null, 30],
    ['253', 'GDTI (documenttype)', null, 30],
    ['254', 'GLN-extensie', null, 20],
    ['30', 'Aantal (variabel)', null, 8],
    ['37', 'Aantal handelseenheden', null, 8],
    ['400', 'Ordernummer klant', null, 30],
    ['401', 'GINC (zendingnummer)', null, 30],
    ['402', 'GSIN (verzendnummer)', 17],
    ['403', 'Routecode', null, 30],
    ['410', 'GLN afleveradres', 13],
    ['411', 'GLN factuuradres', 13],
    ['412', 'GLN leverancier', 13],
    ['413', 'GLN eindbestemming', 13],
    ['414', 'GLN locatie', 13],
    ['415', 'GLN factuurpartij', 13],
    ['416', 'GLN productielocatie', 13],
    ['420', 'Postcode aflevering', null, 20],
    ['421', 'Postcode met landcode', null, 12],
    ['422', 'Land van herkomst', 3],
    ['7003', 'Vervaldatum en -tijd', 10],
    ['8003', 'GRAI (herbruikbaar middel)', null, 30],
    ['8004', 'GIAI (bedrijfsmiddel)', null, 30],
    ['8008', 'Productiedatum en -tijd', null, 12],
    ['8020', 'Betalingsreferentie', null, 25],
    ['90', 'Intern (afgesproken)', null, 30],
  ];
  for (let n = 91; n <= 99; n++) AI_LIST.push([String(n), 'Bedrijfsintern ' + n, null, 90]);
  // Maten en gewichten: 4-cijferige AI's met het aantal decimalen als laatste cijfer.
  const MEASURES = {
    '310': 'Nettogewicht (kg)', '311': 'Lengte (m)', '312': 'Breedte (m)', '313': 'Hoogte (m)',
    '314': 'Oppervlakte (m²)', '315': 'Nettovolume (l)', '316': 'Nettovolume (m³)',
    '330': 'Brutogewicht (kg)', '331': 'Lengte logistiek (m)', '332': 'Breedte logistiek (m)',
    '333': 'Hoogte logistiek (m)', '335': 'Brutovolume (l)', '336': 'Brutovolume (m³)',
  };
  for (const [base, name] of Object.entries(MEASURES)) {
    for (let d = 0; d <= 5; d++) AI_LIST.push([base + d, name, 6, 6, 'dec' + d]);
  }
  const AIS = new Map(AI_LIST.map(([ai, name, fixed, max, type]) => [ai, { ai, name, fixed, max: max || fixed, type }]));

  function findAi(str, pos) {
    for (const len of [2, 3, 4]) {
      const ai = AIS.get(str.substr(pos, len));
      if (ai) return ai;
    }
    return null;
  }

  function formatGs1(ai, value) {
    if (ai.type === 'date' && /^\d{6}$/.test(value)) {
      const [yy, mm, dd] = [value.slice(0, 2), value.slice(2, 4), value.slice(4, 6)];
      return (dd === '00' ? 'eind ' : dd + '-') + mm + '-20' + yy;
    }
    if (ai.type && ai.type.startsWith('dec') && /^\d+$/.test(value)) {
      const d = Number(ai.type.slice(3));
      const num = Number(value) / Math.pow(10, d);
      return num.toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
    }
    return '';
  }

  // Probeert de inhoud als GS1 te lezen. Geeft velden terug of null.
  function parseGs1(raw) {
    let str = raw.trim();
    if (/^\]d2|^\]Q3|^\]C1|^\]e0/.test(str)) str = str.slice(3);
    if (str.startsWith('\x1d')) str = str.slice(1);

    // Variant met haakjes: (01)12345678901231(10)ABC
    if (str.startsWith('(')) {
      const re = /\((\d{2,4})\)([^(]*)/g;
      const out = [];
      let m;
      let used = 0;
      while ((m = re.exec(str))) {
        const ai = AIS.get(m[1]);
        if (!ai) return null;
        out.push(gs1Field(ai, m[2]));
        used += m[0].length;
      }
      return out.length && used === str.length ? out : null;
    }

    if (!/^\d{2}/.test(str)) return null;
    const out = [];
    let pos = 0;
    while (pos < str.length) {
      const ai = findAi(str, pos);
      if (!ai) return null;
      pos += ai.ai.length;
      let value;
      if (ai.fixed) {
        value = str.substr(pos, ai.fixed);
        if (value.length !== ai.fixed) return null;
        pos += ai.fixed;
        if (str[pos] === '\x1d') pos++;
      } else {
        const end = str.indexOf('\x1d', pos);
        const stop = end === -1 ? str.length : end;
        value = str.slice(pos, stop);
        if (value.length > ai.max) return null;
        pos = end === -1 ? str.length : end + 1;
      }
      out.push(gs1Field(ai, value));
    }
    // Eén los numeriek veld is waarschijnlijk geen GS1.
    if (out.length < 2 && !raw.includes('\x1d') && !/^\]/.test(raw) && !raw.startsWith('(')) return null;
    return out;
  }

  function gs1Field(ai, value) {
    return { index: 0, key: '(' + ai.ai + ') ' + ai.name, value, note: formatGs1(ai, value) };
  }


  // ---------- Meerdere scheidingstekens herkennen ----------

  // Tekens die bijna altijd als scheiding bedoeld zijn (geen komma: die zit in bedragen).
  const STRONG = ['gs', 'rs', 'us', 'fs', 'pipe', 'semi', 'tab', 'nl', 'caret', 'tilde'];

  // Geeft de sterke scheidingstekens die voorkomen, meest gebruikt eerst. Alleen als het er 2 of meer zijn.
  function detectSeparators(str) {
    const text = str.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    if (/^(https?:\/\/|www\.)/i.test(text)) return [];
    const found = SEPARATORS.filter((s) => STRONG.includes(s.id))
      .map((s) => ({ s, n: count(text, s.value) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n);
    if (found.length < 2 || found[0].n < 2) return [];
    return found.map((x) => x.s);
  }

  // Een eindteken: het laatste teken is een bekend eindteken en komt verder nergens voor.
  const END_CHARS = ['#', '$', '!', '*', '~', '\x03', '\x04', '\x17', '\x1c'];
  function detectTerminator(str) {
    const text = str.replace(/[\r\n]+$/, '');
    const last = text.slice(-1);
    if (!last || !END_CHARS.includes(last) || text.indexOf(last) !== text.length - 1) return '';
    return last;
  }

  // ---------- Bekende soorten codes ----------

  function field(key, value, note) {
    return { index: 0, key, value: value == null ? '' : String(value), note: note || '' };
  }

  function safeDecode(v) {
    try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { return v; }
  }

  function parseUrl(str) {
    let u;
    try { u = new URL(/^www\./i.test(str) ? 'https://' + str : str); } catch (e) { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const out = [field('Website', u.hostname)];
    if (u.pathname && u.pathname !== '/') out.push(field('Pad', safeDecode(u.pathname)));
    for (const [k, v] of u.searchParams) out.push(field(k, v, 'Parameter'));
    if (u.hash.length > 1) out.push(field('Anker (#)', safeDecode(u.hash.slice(1))));
    return { type: 'url', label: 'Webadres', fields: out };
  }

  const WIFI_KEYS = { S: 'Netwerknaam', P: 'Wachtwoord', T: 'Beveiliging', H: 'Verborgen netwerk', E: 'EAP-methode', I: 'Identiteit', A: 'Anonieme identiteit', PH2: 'Fase 2' };

  function parseWifi(str) {
    const body = str.slice(5);
    const out = [];
    for (const part of splitEscapedKeep(body)) {
      if (!part) continue;
      const at = part.indexOf(':');
      if (at < 1) continue;
      const k = part.slice(0, at).toUpperCase();
      let v = unescapeMe(part.slice(at + 1));
      let note = '';
      if (k === 'T') note = { WPA: 'WPA/WPA2/WPA3', WEP: 'WEP (verouderd)', NOPASS: 'Geen wachtwoord', SAE: 'WPA3' }[v.toUpperCase()] || '';
      if (k === 'H') note = /^true$/i.test(v) ? 'Ja' : 'Nee';
      out.push(field(WIFI_KEYS[k] || k, v, note));
    }
    const order = ['Netwerknaam', 'Wachtwoord', 'Beveiliging'];
    out.sort((a, b) => ((order.indexOf(a.key) + 1) || 9) - ((order.indexOf(b.key) + 1) || 9));
    return out.length ? { type: 'wifi', label: 'Wifi-netwerk', fields: out } : null;
  }

  // Splitst op ; met behoud van de backslashes, zodat de waarde daarna netjes ontsnapt wordt.
  function splitEscapedKeep(str) {
    const out = [];
    let buf = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < str.length) { buf += ch + str[++i]; continue; }
      if (ch === ';') { out.push(buf); buf = ''; continue; }
      buf += ch;
    }
    out.push(buf);
    return out;
  }

  function unescapeMe(v) {
    return v.replace(/\\(.)/g, '$1');
  }

  const MECARD_KEYS = { N: 'Naam', SOUND: 'Uitspraak', TEL: 'Telefoon', 'TEL-AV': 'Videobellen', EMAIL: 'E-mail', NOTE: 'Notitie', BDAY: 'Verjaardag', ADR: 'Adres', URL: 'Website', NICKNAME: 'Bijnaam', ORG: 'Organisatie', TITLE: 'Functie' };

  function parseMecard(str) {
    const out = [];
    for (const part of splitEscapedKeep(str.slice(7))) {
      const at = part.indexOf(':');
      if (at < 1) continue;
      const k = part.slice(0, at).toUpperCase();
      let v = unescapeMe(part.slice(at + 1));
      if (k === 'N') v = v.split(',').reverse().join(' ').trim();
      out.push(field(MECARD_KEYS[k] || k, v, k === 'BDAY' ? fmtDate(v) : ''));
    }
    return out.length ? { type: 'mecard', label: 'Visitekaartje (MECARD)', fields: out } : null;
  }

  const VCARD_KEYS = {
    FN: 'Naam', N: 'Naam (delen)', ORG: 'Organisatie', TITLE: 'Functie', TEL: 'Telefoon', EMAIL: 'E-mail',
    ADR: 'Adres', URL: 'Website', NOTE: 'Notitie', BDAY: 'Verjaardag', NICKNAME: 'Bijnaam', ROLE: 'Rol',
    SUMMARY: 'Titel', DTSTART: 'Begin', DTEND: 'Einde', LOCATION: 'Locatie', DESCRIPTION: 'Beschrijving',
    UID: 'Kenmerk', GEO: 'Coördinaten', ORGANIZER: 'Organisator', RRULE: 'Herhaling', CATEGORIES: 'Categorieën',
  };
  const TYPE_NL = { CELL: 'mobiel', HOME: 'thuis', WORK: 'werk', FAX: 'fax', VOICE: '', PREF: 'voorkeur', INTERNET: '' };

  // vCard en agenda-items (iCalendar): één regel per veld, met doorlopende regels.
  function parseLines(str, kind) {
    const lines = str.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
    const out = [];
    for (const line of lines) {
      const at = line.indexOf(':');
      if (at < 1) continue;
      const head = line.slice(0, at).split(';');
      const k = head[0].toUpperCase().replace(/^ITEM\d+\./, '');
      if (['BEGIN', 'END', 'VERSION', 'PRODID', 'CALSCALE', 'METHOD'].includes(k)) continue;
      let v = line.slice(at + 1).replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
      const types = head.slice(1).join(';').toUpperCase().match(/(?:TYPE=)?(CELL|HOME|WORK|FAX|PREF)/g) || [];
      const typeText = types.map((t) => TYPE_NL[t.replace('TYPE=', '')]).filter(Boolean).join(', ');
      let note = typeText;
      if (k === 'N' || k === 'ADR') v = v.split(';').filter((x) => x.trim()).join(k === 'N' ? ' ' : ', ');
      if (k === 'BDAY' || k.startsWith('DT')) note = [fmtDate(v), note].filter(Boolean).join(' · ');
      out.push(field(VCARD_KEYS[k] || k, v, note));
    }
    // Met een volledige naam (FN) is de naam in delen (N) dubbel.
    const list = out.some((f) => f.key === 'Naam') ? out.filter((f) => f.key !== 'Naam (delen)') : out;
    if (!list.length) return null;
    return kind === 'vcard'
      ? { type: 'vcard', label: 'Visitekaartje (vCard)', fields: list }
      : { type: 'event', label: 'Agenda-afspraak', fields: list };
  }

  // 20261219, 2026-12-19, 20261219T083000Z, 261219 → leesbare datum.
  function fmtDate(v) {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(v).trim());
    if (!m) return '';
    let txt = m[3] + '-' + m[2] + '-' + m[1];
    if (m[4]) txt += ' ' + m[4] + ':' + m[5] + (m[7] ? ' (UTC)' : '');
    return txt;
  }

  // Betaalverzoek (EPC/SEPA-QR, "BCD").
  function parseEpc(str) {
    const l = str.replace(/\r\n/g, '\n').split('\n');
    if (l[0] !== 'BCD' || l.length < 7) return null;
    const names = ['Servicecode', 'Versie', 'Tekenset', 'Soort', 'BIC', 'Ontvanger', 'IBAN', 'Bedrag', 'Doel', 'Betalingskenmerk', 'Omschrijving', 'Info'];
    const out = [];
    l.forEach((v, i) => {
      if (i === 0 || i === 2 || (!v && (i > 6 || i === 4))) return;
      let note = '';
      if (i === 1) note = v === '001' ? 'BIC verplicht' : v === '002' ? 'BIC optioneel' : '';
      if (i === 3) note = v === 'SCT' ? 'SEPA-overboeking' : v === 'INST' ? 'Directe overboeking' : '';
      if (i === 6) note = ibanOk(v) ? '✓ IBAN klopt' : '⚠ IBAN klopt niet';
      if (i === 7 && /^[A-Z]{3}\d/.test(v)) note = Number(v.slice(3)).toLocaleString('nl-NL', { style: 'currency', currency: v.slice(0, 3) });
      out.push(field(names[i] || 'Regel ' + (i + 1), v, note));
    });
    // Belangrijkste gegevens eerst.
    const order = ['Ontvanger', 'IBAN', 'Bedrag', 'Omschrijving', 'Betalingskenmerk'];
    out.sort((a, b) => ((order.indexOf(a.key) + 1) || 9) - ((order.indexOf(b.key) + 1) || 9));
    return { type: 'epc', label: 'Betaalverzoek (SEPA)', fields: out };
  }

  function ibanOk(iban) {
    const s = iban.replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(s)) return false;
    const num = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let r = 0;
    for (const d of num) r = (r * 10 + Number(d)) % 97;
    return r === 1;
  }

  function parseJson(str) {
    let o;
    try { o = JSON.parse(str); } catch (e) { return null; }
    if (!o || typeof o !== 'object') return null;
    const out = [];
    (function walk(v, path) {
      if (v && typeof v === 'object' && Object.keys(v).length) {
        for (const k of Object.keys(v)) walk(v[k], path ? path + (Array.isArray(v) ? '[' + k + ']' : '.' + k) : (Array.isArray(v) ? '[' + k + ']' : k));
      } else {
        out.push(field(path || '(waarde)', v === null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v), typeof v === 'string' ? '' : typeof v === 'number' ? 'getal' : typeof v === 'boolean' ? 'ja/nee' : ''));
      }
    })(o, '');
    return { type: 'json', label: 'JSON-gegevens', fields: out };
  }

  function parseMailto(str) {
    let u;
    try { u = new URL(str); } catch (e) { return null; }
    const out = [field('Aan', safeDecode(u.pathname))];
    const names = { subject: 'Onderwerp', body: 'Bericht', cc: 'Cc', bcc: 'Bcc' };
    for (const [k, v] of u.searchParams) out.push(field(names[k.toLowerCase()] || k, v));
    return { type: 'mail', label: 'E-mail', fields: out };
  }

  function parseMatmsg(str) {
    const names = { TO: 'Aan', SUB: 'Onderwerp', BODY: 'Bericht' };
    const out = [];
    for (const part of splitEscapedKeep(str.slice(7))) {
      const at = part.indexOf(':');
      if (at < 1) continue;
      const k = part.slice(0, at).toUpperCase();
      out.push(field(names[k] || k, unescapeMe(part.slice(at + 1))));
    }
    return out.length ? { type: 'mail', label: 'E-mail', fields: out } : null;
  }

  function parseSms(str) {
    const m = /^(?:smsto|sms|mmsto):([^:?]*)(?:[:?](?:body=)?([\s\S]*))?$/i.exec(str);
    if (!m) return null;
    const out = [field('Nummer', m[1])];
    if (m[2]) out.push(field('Bericht', safeDecode(m[2])));
    return { type: 'sms', label: 'Sms-bericht', fields: out };
  }

  function parseGeo(str) {
    const m = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(-?\d+(?:\.\d+)?))?(?:\?(.*))?$/i.exec(str);
    if (!m) return null;
    const out = [field('Breedtegraad', m[1], Number(m[1]) >= 0 ? 'noord' : 'zuid'), field('Lengtegraad', m[2], Number(m[2]) >= 0 ? 'oost' : 'west')];
    if (m[3]) out.push(field('Hoogte', m[3], 'meter'));
    if (m[4]) for (const [k, v] of new URLSearchParams(m[4])) out.push(field(k === 'q' ? 'Zoekterm' : k, v));
    return { type: 'geo', label: 'Locatie', fields: out };
  }

  // Herkent bekende soorten codes en leest ze veld voor veld uit. Geeft null als het niets bekends is.
  function parseKnown(raw) {
    const str = String(raw || '').trim();
    if (!str || isTemplateCode(str) || str.startsWith('QRKLUIS:')) return null;
    let r = null;
    if (/^WIFI:/i.test(str)) r = parseWifi(str);
    else if (/^MECARD:/i.test(str)) r = parseMecard(str);
    else if (/^BEGIN:VCARD/i.test(str)) r = parseLines(str, 'vcard');
    else if (/^BEGIN:(VEVENT|VCALENDAR)/i.test(str)) r = parseLines(str, 'event');
    else if (/^BCD\r?\n/.test(str)) r = parseEpc(str);
    else if (/^mailto:/i.test(str)) r = parseMailto(str);
    else if (/^MATMSG:/i.test(str)) r = parseMatmsg(str);
    else if (/^(smsto|sms|mmsto):/i.test(str)) r = parseSms(str);
    else if (/^geo:/i.test(str)) r = parseGeo(str);
    else if (/^tel:/i.test(str)) r = { type: 'tel', label: 'Telefoonnummer', fields: [field('Nummer', safeDecode(str.slice(4)))] };
    else if (/^(https?:\/\/|www\.)\S+$/i.test(str)) r = parseUrl(str);
    else if (/^[{[]/.test(str)) r = parseJson(str);
    if (!r || !r.fields.length) return null;
    r.fields.forEach((f, i) => { f.index = i; });
    return r;
  }

  // ---------- Sjablonen ----------

  // Past een sjabloon bij deze inhoud? Zelfde scheidingsteken en aantal velden, en het voorvoegsel klopt.
  function matchesTemplate(t, content) {
    if (isTemplateCode(content)) return false;
    if (t.mode === 'gs1') return !!parseGs1(content);
    if (t.prefix && !content.startsWith(t.prefix)) return false;
    if ((t.fieldNames || []).length < 2) return false;
    // Een ontbrekend eindteken mag: Ontleden meldt dan dat de code niet compleet is.
    return !!(splitTemplate(content, t) || (t.terminator && splitTemplate(content, { ...t, terminator: '' })));
  }

  function findTemplate(templates, content) {
    return templates.find((t) => t.prefix && matchesTemplate(t, content)) ||
      templates.find((t) => !t.prefix && matchesTemplate(t, content)) || null;
  }

  // ---------- Codes maken met een sjabloon ----------

  // Zet ingevulde waarden om in de inhoud van een code, volgens het sjabloon.
  function buildFromTemplate(t, values) {
    if (!values.some((v) => v !== '')) return '';
    const names = t.fieldNames || [];
    return values.map((v, i) => (t.kv ? (names[i] || 'veld' + (i + 1)) + t.kv : '') + v + (i < values.length - 1 ? sepAt(t, i) : '')).join('') + (t.terminator || '');
  }

  // ---------- Sjablonen delen via een QR-code ----------

  const TPL_PREFIX = 'QRKLUIS:SJABLOON:1:';

  function templateToCode(t) {
    const o = { n: t.name, m: t.mode === 'gs1' ? 'gs1' : 'split', s: t.separator || '', k: t.kv || '', p: t.prefix || '', f: t.fieldNames || [] };
    if ((t.fieldDefaults || []).some((d) => d)) o.d = t.fieldDefaults;
    if (hasPerFieldSeparators(t)) o.ss = t.separators;
    if (t.terminator) o.e = t.terminator;
    return TPL_PREFIX + JSON.stringify(o);
  }

  function isTemplateCode(str) {
    return typeof str === 'string' && str.startsWith(TPL_PREFIX);
  }

  function templateFromCode(str) {
    if (!isTemplateCode(str)) return null;
    try {
      const o = JSON.parse(str.slice(TPL_PREFIX.length));
      if (!o || typeof o.n !== 'string' || !o.n.trim()) return null;
      const list = (a) => (Array.isArray(a) ? a.map((x) => String(x == null ? '' : x)) : []);
      return {
        name: o.n.trim().slice(0, 60),
        mode: o.m === 'gs1' ? 'gs1' : 'split',
        separator: String(o.s || ''),
        kv: String(o.k || ''),
        prefix: String(o.p || ''),
        fieldNames: list(o.f),
        fieldDefaults: list(o.d),
        separators: list(o.ss),
        terminator: String(o.e || ''),
      };
    } catch (e) {
      return null;
    }
  }

  window.Decoder = {
    tokens, hex, SEPARATORS, detectSeparator, split, parseGs1, matchesTemplate, findTemplate,
    buildFromTemplate, templateToCode, templateFromCode, isTemplateCode,
    splitMulti, splitTemplate, detectSeparators, detectTerminator, parseKnown, ibanOk, sepAt, hasPerFieldSeparators, unescapeSep, parseSepList, stripTerminator,
  };
})();
