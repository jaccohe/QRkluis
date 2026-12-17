// QR-hulpfuncties: soort herkennen, inhoud opbouwen en QR-afbeeldingen maken.
(function () {
  'use strict';

  const KIND_LABELS = {
    text: 'Tekst',
    url: 'Link',
    wifi: 'Wifi',
    email: 'E-mail',
    tel: 'Telefoon',
    sms: 'Sms',
    contact: 'Contact',
    geo: 'Locatie',
    template: 'Sjabloon',
  };

  function detectKind(content) {
    const c = (content || '').trim();
    if (/^https?:\/\//i.test(c) || /^www\./i.test(c)) return 'url';
    if (/^WIFI:/i.test(c)) return 'wifi';
    if (/^mailto:/i.test(c) || /^MATMSG:/i.test(c)) return 'email';
    if (/^tel:/i.test(c)) return 'tel';
    if (/^(sms|smsto):/i.test(c)) return 'sms';
    if (/^BEGIN:VCARD/i.test(c) || /^MECARD:/i.test(c)) return 'contact';
    if (/^geo:/i.test(c)) return 'geo';
    if (c.startsWith('QRKLUIS:SJABLOON:')) return 'template';
    return 'text';
  }

  // Link die de browser veilig kan openen, of null.
  function openableHref(content) {
    const c = (content || '').trim();
    if (/^https?:\/\//i.test(c)) return c;
    if (/^www\./i.test(c)) return 'https://' + c;
    if (/^(mailto|tel|sms|geo):/i.test(c)) return c;
    if (/^smsto:/i.test(c)) {
      const [, num, body] = c.match(/^smsto:([^:]*):?(.*)$/i) || [];
      return 'sms:' + (num || '') + (body ? '?body=' + encodeURIComponent(body) : '');
    }
    return null;
  }

  function escapeWifi(s) {
    return String(s).replace(/([\\;,:"])/g, '\\$1');
  }

  function parseWifi(content) {
    const out = {};
    const body = content.replace(/^WIFI:/i, '');
    const re = /([A-Z]):((?:\\.|[^;])*);/gi;
    let m;
    while ((m = re.exec(body))) out[m[1].toUpperCase()] = m[2].replace(/\\(.)/g, '$1');
    return out;
  }

  // Leesbare samenvatting voor in de lijst.
  function summary(content) {
    const kind = detectKind(content);
    const c = content.trim();
    if (kind === 'wifi') {
      const w = parseWifi(c);
      return 'Netwerk: ' + (w.S || '?');
    }
    if (kind === 'email') return c.replace(/^mailto:/i, '').split('?')[0];
    if (kind === 'tel') return c.replace(/^tel:/i, '');
    if (kind === 'sms') return c.replace(/^(sms|smsto):/i, '').split(/[:?]/)[0];
    if (kind === 'contact') {
      const fn = c.match(/^FN:(.*)$/im) || c.match(/N:([^;]*)/i);
      return fn ? fn[1].trim() : 'Contactkaart';
    }
    return c.replace(/\s+/g, ' ').slice(0, 140);
  }

  // Bouw de QR-inhoud op uit formuliervelden.
  function buildPayload(kind, f) {
    switch (kind) {
      case 'url': {
        const u = (f.url || '').trim();
        if (!u) return '';
        return /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u;
      }
      case 'wifi': {
        if (!f.ssid) return '';
        const enc = f.enc || 'WPA';
        let s = 'WIFI:T:' + (enc === 'nopass' ? 'nopass' : enc) + ';S:' + escapeWifi(f.ssid) + ';';
        if (enc !== 'nopass' && f.password) s += 'P:' + escapeWifi(f.password) + ';';
        if (f.hidden) s += 'H:true;';
        return s + ';';
      }
      case 'email': {
        if (!f.to) return '';
        const params = [];
        if (f.subject) params.push('subject=' + encodeURIComponent(f.subject));
        if (f.body) params.push('body=' + encodeURIComponent(f.body));
        return 'mailto:' + f.to.trim() + (params.length ? '?' + params.join('&') : '');
      }
      case 'tel':
        return f.number ? 'tel:' + f.number.replace(/[^\d+]/g, '') : '';
      case 'sms':
        if (!f.number) return '';
        return 'SMSTO:' + f.number.replace(/[^\d+]/g, '') + ':' + (f.body || '');
      default:
        return f.text || '';
    }
  }

  function make(content, ecl) {
    const qr = qrcode(0, ecl || 'M');
    qr.addData(content, 'Byte');
    qr.make();
    return qr;
  }

  // ---------- Data Matrix (via ZXing, pas geladen als het nodig is) ----------

  let zxingPromise = null;
  function loadZxing() {
    if (window.ZXing) return Promise.resolve();
    if (!zxingPromise) {
      zxingPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'vendor/zxing.min.js';
        s.onload = () => resolve();
        s.onerror = () => { zxingPromise = null; reject(new Error('ZXing niet geladen')); };
        document.head.appendChild(s);
      });
    }
    return zxingPromise;
  }

  // Zorgt dat het gevraagde formaat getekend kan worden.
  function ready(format) {
    return format === 'datamatrix' ? loadZxing().catch(() => {}) : Promise.resolve();
  }

  // De Data Matrix-tekenaar kan alleen Latin-1 (geen emoji of tekens als ✓).
  function canDataMatrix(content) {
    return /^[\u0000-\u00ff]*$/.test(content);
  }

  // Welk formaat er echt getekend wordt: Data Matrix als dat kan, anders QR.
  function drawnFormat(content, format) {
    return format === 'datamatrix' && window.ZXing && canDataMatrix(content) ? 'datamatrix' : 'qr';
  }

  // Raster van modules: { w, h, dark(x, y), margin }.
  function matrix(content, ecl, format) {
    if (drawnFormat(content, format) === 'datamatrix') {
      const hints = new Map();
      hints.set(ZXing.EncodeHintType.DATA_MATRIX_SHAPE, 1); // vierkant
      const m = new ZXing.DataMatrixWriter().encode(content, ZXing.BarcodeFormat.DATA_MATRIX, 0, 0, hints);
      return { w: m.getWidth(), h: m.getHeight(), dark: (x, y) => m.get(x, y), margin: 2 };
    }
    const qr = make(content, ecl);
    const n = qr.getModuleCount();
    return { w: n, h: n, dark: (x, y) => qr.isDark(y, x), margin: 4 };
  }

  // Tekent de code op een canvas (met witte rand), schaalbaar en scherp.
  function toCanvas(content, opts) {
    const o = Object.assign({ size: 512, ecl: 'M', format: 'qr' }, opts);
    const m = matrix(content, o.ecl, o.format);
    const tw = m.w + m.margin * 2;
    const th = m.h + m.margin * 2;
    const cell = Math.max(1, Math.floor(o.size / Math.max(tw, th)));
    const canvas = document.createElement('canvas');
    canvas.width = cell * tw;
    canvas.height = cell * th;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        if (m.dark(x, y)) ctx.fillRect((x + m.margin) * cell, (y + m.margin) * cell, cell, cell);
      }
    }
    return canvas;
  }

  function toSvg(content, ecl, format) {
    const m = matrix(content, ecl, format);
    const tw = m.w + m.margin * 2;
    const th = m.h + m.margin * 2;
    let d = '';
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        if (m.dark(x, y)) d += 'M' + (x + m.margin) + ' ' + (y + m.margin) + 'h1v1h-1z';
      }
    }
    const label = drawnFormat(content, format) === 'datamatrix' ? 'Data Matrix' : 'QR-code';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + tw + ' ' + th +
      '" shape-rendering="crispEdges" role="img" aria-label="' + label + '"><rect width="100%" height="100%" fill="#fff"/><path d="' +
      d + '" fill="#000"/></svg>';
  }

  // UTF-8 ondersteuning voor de generator.
  if (window.qrcode && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  }

  window.QR = { KIND_LABELS, detectKind, openableHref, parseWifi, summary, buildPayload, toCanvas, toSvg, loadZxing, ready, canDataMatrix, drawnFormat };
})();
