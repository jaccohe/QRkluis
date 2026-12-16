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

  // Tekent de QR-code op een canvas (met witte rand), schaalbaar en scherp.
  function toCanvas(content, opts) {
    const o = Object.assign({ size: 512, margin: 4, ecl: 'M' }, opts);
    const qr = make(content, o.ecl);
    const count = qr.getModuleCount();
    const total = count + o.margin * 2;
    const cell = Math.max(1, Math.floor(o.size / total));
    const px = cell * total;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = px;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect((c + o.margin) * cell, (r + o.margin) * cell, cell, cell);
      }
    }
    return canvas;
  }

  function toSvg(content, ecl) {
    const qr = make(content, ecl);
    const count = qr.getModuleCount();
    const m = 4;
    const n = count + m * 2;
    let d = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) d += 'M' + (c + m) + ' ' + (r + m) + 'h1v1h-1z';
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n +
      '" shape-rendering="crispEdges" role="img" aria-label="QR-code"><rect width="100%" height="100%" fill="#fff"/><path d="' +
      d + '" fill="#000"/></svg>';
  }

  // UTF-8 ondersteuning voor de generator.
  if (window.qrcode && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  }

  window.QR = { KIND_LABELS, detectKind, openableHref, parseWifi, summary, buildPayload, toCanvas, toSvg };
})();
