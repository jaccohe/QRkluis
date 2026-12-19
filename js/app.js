// QRkluis: scannen, bewaren, bewerken en maken van QR-codes.
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const dateFmt = new Intl.DateTimeFormat('nl-NL', { dateStyle: 'medium', timeStyle: 'short' });

  // ---------- Algemeen ----------

  // Lange inhoud ingeklapt tonen, met een knop om alles te zien. Stuurtekens worden zichtbaar.
  function showContent(pre, btn, text) {
    pre.textContent = '';
    for (const t of Decoder.tokens(text)) {
      if (t.ctrl) {
        const span = document.createElement('span');
        span.className = 'ctrl';
        span.textContent = t.ctrl;
        pre.appendChild(span);
      } else {
        pre.appendChild(document.createTextNode(t.text));
      }
    }
    const long = text.length > 240 || text.split('\n').length > 6;
    pre.classList.toggle('clamped', long);
    btn.hidden = !long;
    btn.textContent = 'Toon alles (' + Array.from(text).length + ' tekens)';
    btn.onclick = () => {
      const clamped = pre.classList.toggle('clamped');
      btn.textContent = clamped ? 'Toon alles (' + Array.from(text).length + ' tekens)' : 'Minder tonen';
    };
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Gekopieerd');
    } catch (e) {
      toast('Kopiëren lukt niet in deze browser');
    }
  }

  function safeFileName(s) {
    return (s || 'qr-code').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'qr-code';
  }

  function downloadPng(content, name, ecl, format) {
    const canvas = QR.toCanvas(content, { size: 1024, ecl, format });
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = safeFileName(name) + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // Tekent een QR-code of Data Matrix. Laad Data Matrix eerst met QR.ready('datamatrix').
  function renderQrInto(el, content, ecl, format) {
    el.textContent = '';
    if (!content) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Vul iets in om een QR-code te zien.';
      el.appendChild(p);
      return false;
    }
    try {
      el.innerHTML = QR.toSvg(content, ecl, format);
      if (format === 'datamatrix' && QR.drawnFormat(content, format) !== 'datamatrix') {
        const p = document.createElement('p');
        p.className = 'muted small';
        p.textContent = QR.canDataMatrix(content)
          ? 'Data Matrix kon niet worden geladen; getoond als QR-code.'
          : 'Data Matrix kan deze tekens niet bevatten; getoond als QR-code.';
        el.appendChild(p);
      }
      return true;
    } catch (e) {
      const p = document.createElement('p');
      p.className = 'error';
      p.textContent = 'Te veel tekst voor één code.';
      el.appendChild(p);
      return false;
    }
  }

  function updateOnlineBadge() {
    $('#offline-badge').hidden = navigator.onLine;
  }
  window.addEventListener('online', updateOnlineBadge);
  window.addEventListener('offline', updateOnlineBadge);
  updateOnlineBadge();

  // ---------- Tabs ----------

  let currentTab = 'scan';
  function showTab(name) {
    currentTab = name;
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on);
    });
    document.querySelectorAll('.view').forEach((v) => { v.hidden = v.dataset.view !== name; });
    if (name !== 'scan') stopCamera();
    if (name === 'scan') { renderFavorites(); autoStartCamera(); }
    if (name === 'vault') renderVault();
    if (name === 'history') renderHistory();
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

  // ---------- Scannen ----------

  const video = $('#video');
  const scanCanvas = $('#scan-canvas');
  const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
  let stream = null;
  let scanning = false;
  let lastScan = '';
  let lastFormat = 'qr';
  let lastFromPhone = false;
  let detector = null;
  let detectorHasDataMatrix = false;

  // Ingebouwde scanner (o.a. Chrome op Android) voor QR en Data Matrix.
  if ('BarcodeDetector' in window) {
    try {
      BarcodeDetector.getSupportedFormats().then((formats) => {
        const wanted = ['qr_code', 'data_matrix'].filter((f) => formats.includes(f));
        if (wanted.length) detector = new BarcodeDetector({ formats: wanted });
        detectorHasDataMatrix = wanted.includes('data_matrix');
      }).catch(() => {});
    } catch (e) { /* geen ondersteuning */ }
  }

  // Reserve voor Data Matrix: ZXing, pas geladen als het nodig is.
  let dmReader = null;
  function loadZxing() {
    return QR.loadZxing().then(() => {
      if (!dmReader) dmReader = new ZXing.DataMatrixReader();
    });
  }

  function decodeDataMatrix(img) {
    if (!dmReader) return null;
    const { data, width, height } = img;
    const lum = new Uint8ClampedArray(width * height);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
      lum[j] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
    }
    try {
      const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.RGBLuminanceSource(lum, width, height)));
      return dmReader.decode(bitmap).getText();
    } catch (e) {
      return null;
    }
  }

  const FORMAT_NAMES = { qr: 'QR-code', datamatrix: 'Data Matrix' };

  function showScanError(msg) {
    const el = $('#scan-error');
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  async function startCamera() {
    showScanError('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showScanError('Deze browser geeft geen toegang tot de camera. Gebruik "Uit afbeelding scannen".');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      $('#scan-placeholder').hidden = true;
      $('#btn-stop-camera').hidden = false;
      $('#scan-result').hidden = true;
      scanning = true;
      requestAnimationFrame(scanLoop);
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      showScanError(denied
        ? 'Geen toestemming voor de camera. Sta cameratoegang toe in je browserinstellingen.'
        : 'De camera kon niet worden gestart.');
      stopCamera();
    }
  }

  function stopCamera() {
    scanning = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    $('#scan-placeholder').hidden = false;
    $('#btn-stop-camera').hidden = true;
  }

  // Geeft { value, format } terug, of null als er niets gevonden is.
  async function decodeSource(source, w, h) {
    if (detector) {
      try {
        const codes = await detector.detect(source);
        if (codes.length) {
          return { value: codes[0].rawValue, format: codes[0].format === 'data_matrix' ? 'datamatrix' : 'qr' };
        }
        if (detectorHasDataMatrix) return null;
      } catch (e) { /* val terug op jsQR en ZXing */ }
    }
    const max = 1000;
    const scale = Math.min(1, max / Math.max(w, h));
    scanCanvas.width = Math.round(w * scale);
    scanCanvas.height = Math.round(h * scale);
    scanCtx.drawImage(source, 0, 0, scanCanvas.width, scanCanvas.height);
    const img = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    if (!detector) {
      const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
      if (res) return { value: res.data, format: 'qr' };
    }
    try { await loadZxing(); } catch (e) { return null; }
    const dm = decodeDataMatrix(img);
    return dm ? { value: dm, format: 'datamatrix' } : null;
  }

  let busy = false;
  let lastTick = 0;
  async function scanLoop(ts) {
    if (!scanning) return;
    if (!busy && ts - lastTick > 120 && video.readyState >= 2 && video.videoWidth) {
      lastTick = ts;
      busy = true;
      try {
        const found = await decodeSource(video, video.videoWidth, video.videoHeight);
        if (found && scanning) {
          onScanned(found.value, found.format);
          busy = false;
          return;
        }
      } catch (e) { /* volgende frame */ }
      busy = false;
    }
    requestAnimationFrame(scanLoop);
  }

  // fromPhone: de scan is via een koppeling van je telefoon ontvangen.
  function onScanned(value, format, fromPhone) {
    stopCamera();
    if (navigator.vibrate && !fromPhone) navigator.vibrate(60);
    lastScan = value;
    lastFormat = format || 'qr';
    lastFromPhone = !!fromPhone;
    const kind = QR.detectKind(value);
    const pairCode = Link.isPairCode(value);
    // Een koppelcode bevat een geheim: niet in de geschiedenis zetten en niet doorsturen.
    if (!pairCode) DB.logScan(value, kind, lastFormat).catch(() => {});
    $('#scan-result-type').textContent = pairCode ? 'Koppelcode' : QR.KIND_LABELS[kind];
    $('#scan-result-format').textContent = FORMAT_NAMES[lastFormat];
    $('#scan-result-from').textContent = fromPhone ? 'Van je telefoon' : 'Gescand';
    $('#btn-scan-pair').hidden = !pairCode;
    $('#btn-scan-save').hidden = pairCode;
    $('#btn-scan-decode').hidden = pairCode;
    $('#btn-scan-send').hidden = pairCode || fromPhone || !Link.isPhone();
    $('#btn-scan-import-tpl').hidden = !Decoder.isTemplateCode(value);
    $('#btn-scan-fill').hidden = !fillTemplateFor(value);
    showContent($('#scan-result-content'), $('#btn-scan-more'), value);
    const href = QR.openableHref(value);
    const open = $('#btn-scan-open');
    open.hidden = !href;
    if (href) open.href = href;
    $('#scan-result').hidden = false;
    $('#scan-result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (!pairCode && !fromPhone && Link.autoSend()) sendToComputer(value, lastFormat);
  }

  async function sendToComputer(value, format) {
    if (!Link.canSend()) {
      toast('Niet verbonden met je computer');
      return;
    }
    toast(await Link.send(value, format) ? 'Naar je computer gestuurd' : 'Versturen naar je computer mislukt');
  }

  // Scan ontvangen van de gekoppelde telefoon (op de computer).
  async function onReceivedFromPhone(value, format) {
    if (format === 'datamatrix') await QR.ready('datamatrix').catch(() => {});
    onScanned(value, format, true);
    if (currentTab !== 'scan') showTab('scan');
    if (Link.autoCopy()) {
      try {
        await navigator.clipboard.writeText(value);
        toast('Ontvangen van je telefoon en gekopieerd');
        return;
      } catch (e) { /* kopiëren mag alleen als het venster actief is */ }
    }
    toast('Ontvangen van je telefoon');
  }

  $('#btn-start-camera').addEventListener('click', startCamera);
  $('#btn-stop-camera').addEventListener('click', stopCamera);
  $('#btn-scan-again').addEventListener('click', startCamera);
  $('#btn-scan-copy').addEventListener('click', () => copy(lastScan));
  $('#btn-scan-decode').addEventListener('click', () => lastScan && openDecoder(lastScan));
  $('#btn-scan-fill').addEventListener('click', () => lastScan && openFill(lastScan, { format: lastFormat }));
  $('#btn-scan-import-tpl').addEventListener('click', () => lastScan && importTemplateCode(lastScan));
  $('#btn-scan-send').addEventListener('click', () => lastScan && sendToComputer(lastScan, lastFormat));
  $('#btn-scan-pair').addEventListener('click', async () => {
    if (!lastScan || !Link.isPairCode(lastScan)) return;
    $('#scan-result').hidden = true;
    await Link.pairWithCode(lastScan);
  });
  $('#btn-scan-save').addEventListener('click', async () => {
    if (!lastScan) return;
    const item = await DB.add({ content: lastScan, kind: QR.detectKind(lastScan), source: 'scanned', format: lastFormat });
    toast('Opgeslagen in je kluis');
    $('#scan-result').hidden = true;
    showTab('vault');
    openDetail(item.id);
  });

  $('#scan-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    showScanError('');
    try {
      const bitmap = await createImageBitmap(file);
      const found = await decodeSource(bitmap, bitmap.width, bitmap.height);
      if (found) onScanned(found.value, found.format);
      else showScanError('Geen QR-code of Data Matrix gevonden in deze afbeelding.');
    } catch (err) {
      showScanError('Deze afbeelding kon niet worden gelezen.');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if (currentTab === 'scan') autoStartCamera();
  });

  // Camera direct openen, behalve als er een scanresultaat openstaat of de bewerkvenster open is.
  function autoStartCamera() {
    if (stream || scanning || currentTab !== 'scan') return;
    if (!$('#scan-result').hidden || $('#detail').open) return;
    startCamera();
  }

  // ---------- Favorieten op het scanscherm ----------

  async function renderFavorites() {
    const favs = (await DB.all()).filter((i) => i.favorite);
    if (favs.some((i) => i.format === 'datamatrix')) await QR.ready('datamatrix');
    const list = $('#fav-list');
    list.textContent = '';
    $('#fav-section').hidden = favs.length === 0;
    for (const item of favs) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.className = 'fav';
      btn.addEventListener('click', () => openView(item.id));
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      try { thumb.innerHTML = QR.toSvg(item.content, 'L', item.format); } catch (e) { thumb.textContent = '?'; }
      const name = document.createElement('div');
      name.className = 'fav-name';
      name.textContent = item.title || QR.summary(item.content) || 'Zonder naam';
      btn.append(thumb, name);
      li.appendChild(btn);
      list.appendChild(li);
    }
  }

  // ---------- Kluis ----------

  async function renderVault() {
    const list = $('#vault-list');
    const q = $('#search').value.trim().toLowerCase();
    const filter = $('#filter').value;
    let items = await DB.all();
    if (filter === 'fav') items = items.filter((i) => i.favorite);
    if (filter === 'scanned' || filter === 'created') items = items.filter((i) => i.source === filter);
    if (q) {
      items = items.filter((i) => [i.title, i.content, i.notes].some((s) => (s || '').toLowerCase().includes(q)));
    }
    if (items.some((i) => i.format === 'datamatrix')) await QR.ready('datamatrix');
    list.textContent = '';
    const total = (await DB.all()).length;
    $('#vault-empty').hidden = total > 0;
    if (total > 0 && items.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted center-text';
      li.textContent = 'Niets gevonden.';
      list.appendChild(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.className = 'item';
      btn.addEventListener('click', () => openView(item.id));

      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      try { thumb.innerHTML = QR.toSvg(item.content, 'L', item.format); } catch (e) { thumb.textContent = '?'; }

      const body = document.createElement('div');
      body.className = 'item-body';
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = (item.favorite ? '★ ' : '') + (item.title || QR.summary(item.content) || 'Zonder naam');
      const sub = document.createElement('div');
      sub.className = 'item-sub';
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = QR.KIND_LABELS[item.kind] || 'Tekst';
      const meta = document.createElement('span');
      meta.className = 'muted small';
      meta.textContent = (item.title ? QR.summary(item.content) + ' · ' : '') + dateFmt.format(item.updatedAt);
      sub.append(chip, meta);
      body.append(title, sub);
      btn.append(thumb, body);
      li.appendChild(btn);
      list.appendChild(li);
    }
  }

  $('#search').addEventListener('input', renderVault);
  $('#filter').addEventListener('change', renderVault);

  // ---------- Geschiedenis ----------

  function smallBtn(label, onClick, cls) {
    const b = document.createElement('button');
    b.className = 'btn ghost' + (cls ? ' ' + cls : '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  async function renderHistory() {
    const list = $('#history-list');
    const q = $('#history-search').value.trim().toLowerCase();
    const all = await DB.history();
    const saved = new Set((await DB.all()).map((i) => i.content));
    const items = q ? all.filter((i) => i.content.toLowerCase().includes(q)) : all;
    list.textContent = '';
    $('#history-empty').hidden = all.length > 0;
    $('#btn-history-clear').hidden = all.length === 0;
    if (all.length && !items.length) {
      const li = document.createElement('li');
      li.className = 'muted center-text';
      li.textContent = 'Niets gevonden.';
      list.appendChild(li);
      return;
    }
    for (const h of items) {
      const li = document.createElement('li');
      li.className = 'hist';
      const head = document.createElement('div');
      head.className = 'item-sub';
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = QR.KIND_LABELS[h.kind] || 'Tekst';
      const time = document.createElement('span');
      time.className = 'muted small';
      if (h.format === 'datamatrix') {
        const fmt = document.createElement('span');
        fmt.className = 'chip';
        fmt.textContent = 'Data Matrix';
        head.append(fmt);
      }
      time.textContent = dateFmt.format(h.scannedAt) + (saved.has(h.content) ? ' · in kluis' : '');
      head.append(chip, time);
      const content = document.createElement('p');
      content.className = 'hist-content';
      content.textContent = h.kind === 'wifi' || h.kind === 'contact' ? QR.summary(h.content) : h.content;
      const actions = document.createElement('div');
      actions.className = 'hist-actions';
      if (!saved.has(h.content)) {
        actions.appendChild(smallBtn('Opslaan in kluis', async () => {
          const item = await DB.add({ content: h.content, kind: h.kind, source: 'scanned', format: h.format || 'qr', createdAt: h.scannedAt });
          toast('Opgeslagen in je kluis');
          await renderHistory();
          openDetail(item.id);
        }, 'primary'));
      }
      const href = QR.openableHref(h.content);
      if (href) {
        const a = document.createElement('a');
        a.className = 'btn ghost';
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Openen';
        actions.appendChild(a);
      }
      actions.appendChild(smallBtn('Kopiëren', () => copy(h.content)));
      if (Decoder.isTemplateCode(h.content)) actions.appendChild(smallBtn('Sjabloon importeren', () => importTemplateCode(h.content), 'primary'));
      else actions.appendChild(smallBtn('Ontleden', () => openDecoder(h.content)));
      actions.appendChild(smallBtn('Verwijderen', async () => {
        await DB.removeHistory(h.id);
        renderHistory();
      }, 'danger'));
      li.append(head, content, actions);
      list.appendChild(li);
    }
  }

  $('#history-search').addEventListener('input', renderHistory);
  $('#btn-history-clear').addEventListener('click', async () => {
    if (!confirm('De hele scangeschiedenis wissen? Je kluis blijft bewaard.')) return;
    await DB.clearHistory();
    toast('Geschiedenis gewist');
    renderHistory();
  });

  // ---------- Ontleden ----------

  const decDialog = $('#decoder');
  const dec = { content: '', templates: [], template: null };

  // Zet stuurtekens om in zichtbare blokjes.
  function renderTokens(el, str) {
    el.textContent = '';
    appendTokens(el, str);
  }

  function appendTokens(el, str) {
    for (const t of Decoder.tokens(str)) {
      if (t.ctrl) {
        const span = document.createElement('span');
        span.className = 'ctrl';
        span.textContent = t.ctrl;
        span.title = 'Stuurteken ' + t.ctrl;
        el.appendChild(span);
      } else {
        el.appendChild(document.createTextNode(t.text));
      }
    }
  }

  // Toont de inhoud met elk scheidingsteken in zijn eigen kleur, en het eindteken apart.
  // seps: lijst van tekens, op volgorde van kleur. end: eindteken dat aan het einde staat.
  // Elk veld krijgt een eigen stukje (data-i), zodat een getikt veld hier oplicht.
  function renderMarked(el, str, seps, end) {
    el.textContent = '';
    const tail = end && str.endsWith(end) ? end : '';
    const body = tail ? str.slice(0, -tail.length) : str;
    const order = seps.filter(Boolean).map((s, i) => ({ s, i })).sort((a, b) => b.s.length - a.s.length);
    let buf = '';
    let i = 0;
    let fieldNo = 0;
    const flush = () => {
      const seg = document.createElement('span');
      seg.className = 'seg';
      seg.dataset.i = fieldNo;
      appendTokens(seg, buf);
      el.appendChild(seg);
      buf = '';
    };
    while (i < body.length) {
      const hit = order.length ? order.find((o) => body.startsWith(o.s, i)) : null;
      if (hit) {
        flush();
        fieldNo++;
        const mark = document.createElement('span');
        mark.className = 'sepmark sc-' + (hit.i % 4);
        mark.title = 'Scheidingsteken ' + describeSep(hit.s);
        appendTokens(mark, hit.s);
        el.appendChild(mark);
        i += hit.s.length;
      } else {
        buf += body[i];
        i++;
      }
    }
    flush();
    if (tail) {
      const mark = document.createElement('span');
      mark.className = 'sepmark endmark';
      mark.title = 'Eindteken';
      appendTokens(mark, tail);
      el.appendChild(mark);
    }
  }

  // Scheidingstekens op volgorde van hoe vaak ze voorkomen; de eerste is de hoofdscheiding.
  function separatorRanking(fields) {
    const counts = new Map();
    for (const f of fields) if (f.after) counts.set(f.after, (counts.get(f.after) || 0) + 1);
    return Array.from(counts.keys()).sort((a, b) => counts.get(b) - counts.get(a));
  }

  function fillSeparatorSelect(gs1Ok) {
    const sel = $('#dec-sep');
    sel.textContent = '';
    const detected = Decoder.detectSeparator(dec.content);
    sel.add(new Option('Automatisch' + (detected ? ': ' + detected.label : ' (niets gevonden)'), 'auto'));
    if (dec.known) sel.add(new Option('Herkend: ' + dec.known.label, 'known'));
    if (gs1Ok) sel.add(new Option('GS1 (productcodes, Data Matrix-labels)', 'gs1'));
    sel.add(new Option('Niet splitsen', 'none'));
    for (const s of Decoder.SEPARATORS) {
      const n = dec.content.split(s.value).length - 1;
      sel.add(new Option(s.label + (n ? ' · ' + n + '×' : ''), s.id));
    }
    sel.add(new Option('Eigen teken…', 'custom'));
    sel.add(new Option('Meerdere tekens tegelijk…', 'multi'));
    renderMultiChips();
  }

  // Keuzeknoppen voor splitsen op meerdere tekens; tekens die voorkomen staan voorop.
  function renderMultiChips(selected) {
    const wrap = $('#dec-multi');
    const keep = selected || multiSelection();
    wrap.textContent = '';
    const withCount = Decoder.SEPARATORS.map((s) => ({ s, n: dec.content.split(s.value).length - 1 }))
      .sort((a, b) => (b.n > 0) - (a.n > 0));
    for (const { s, n } of withCount) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip-toggle';
      b.dataset.sep = s.id;
      b.textContent = s.label.split(' (')[0] + (n ? ' · ' + n + '×' : '');
      b.title = s.label;
      b.setAttribute('aria-pressed', keep.includes(s.id));
      b.addEventListener('click', () => {
        b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
        renderDecoder();
      });
      wrap.appendChild(b);
    }
  }

  function multiSelection() {
    return Array.from(document.querySelectorAll('#dec-multi .chip-toggle[aria-pressed="true"]'), (b) => b.dataset.sep);
  }

  function multiSeparators() {
    const seps = multiSelection().map((id) => Decoder.SEPARATORS.find((s) => s.id === id).value);
    for (const extra of Decoder.parseSepList($('#dec-multi-custom').value)) {
      if (!seps.includes(extra)) seps.push(extra);
    }
    return seps;
  }

  function currentSeparator() {
    const v = $('#dec-sep').value;
    if (v === 'auto') { const d = Decoder.detectSeparator(dec.content); return d ? d.value : ''; }
    if (v === 'custom') return Decoder.unescapeSep($('#dec-custom').value);
    if (v === 'none' || v === 'gs1' || v === 'known' || v === 'multi' || v === 'template') return '';
    const s = Decoder.SEPARATORS.find((x) => x.id === v);
    return s ? s.value : '';
  }

  function currentNames() {
    return Array.from(document.querySelectorAll('#dec-fields .dec-name'), (i) => i.value.trim());
  }

  function renderDecoder(names) {
    const raw = $('#dec-raw');
    $('#dec-raw-len').textContent = '(' + Array.from(dec.content).length + ' tekens)';

    const mode = $('#dec-sep').value;
    $('#dec-custom-wrap').hidden = mode !== 'custom';
    $('#dec-multi-wrap').hidden = mode !== 'multi';
    const fixed = mode === 'gs1' || mode === 'known';
    $('#dec-kv-wrap').hidden = fixed || mode === 'template';
    $('#dec-end-wrap').hidden = fixed;
    $('#dec-tpl-box').hidden = mode === 'known';
    const keepNames = names || currentNames();

    // Eindteken: haal het eraf voor het splitsen en meld of het einde van de code is bereikt.
    const end = fixed ? '' : Decoder.unescapeSep($('#dec-end').value);
    let body = dec.content;
    let endFound = null;
    if (end) {
      const stripped = Decoder.stripTerminator(dec.content, end);
      endFound = stripped !== null;
      if (endFound) body = stripped;
    }

    let fields;
    let kind = '';
    if (mode === 'known' && dec.known) {
      fields = dec.known.fields;
      kind = dec.known.label;
      $('#dec-info').textContent = fields.length + (fields.length === 1 ? ' veld' : ' velden') + ' uitgelezen.';
    } else if (mode === 'gs1') {
      fields = Decoder.parseGs1(dec.content) || [];
      kind = 'GS1-productcode';
      $('#dec-info').textContent = fields.length + ' GS1-velden herkend.';
    } else if (mode === 'template' && dec.template) {
      fields = Decoder.splitTemplate(body, { ...dec.template, terminator: '' });
      $('#dec-info').textContent = fields
        ? fields.length + ' velden, met een eigen scheidingsteken per veld (sjabloon).'
        : 'Deze inhoud past niet op het sjabloon "' + dec.template.name + '".';
      fields = fields || [];
      kind = 'Sjabloon: ' + dec.template.name;
    } else if (mode === 'multi') {
      const seps = multiSeparators();
      fields = Decoder.splitMulti(body, seps, $('#dec-kv').value);
      $('#dec-info').textContent = seps.length
        ? fields.length + ' velden, gesplitst op ' + seps.length + ' tekens.'
        : 'Kies hieronder één of meer tekens.';
    } else {
      const sep = currentSeparator();
      fields = Decoder.split(body, sep, $('#dec-kv').value);
      $('#dec-info').textContent = sep
        ? fields.length + ' velden, gesplitst op ' + describeSep(sep) + '.'
        : 'Niet gesplitst. Kies een scheidingsteken.';
    }
    dec.fields = fields;
    if (!kind && dec.template && mode !== 'none') kind = 'Sjabloon: ' + dec.template.name;
    $('#dec-kind').hidden = !kind;
    $('#dec-kind').textContent = kind;

    // Meerdere scheidingstekens: de meest gebruikte is de hoofdscheiding, de andere
    // krijgen een gekleurde scheidslijn zodat de groepen in de data zichtbaar worden.
    const perField = mode === 'multi' || mode === 'template';
    const ranking = perField ? separatorRanking(fields) : [];
    const grouped = ranking.length > 1;
    const plainSep = perField || fixed ? '' : currentSeparator();

    if ($('#dec-hex').checked) raw.textContent = Decoder.hex(dec.content);
    else if (fixed) renderTokens(raw, dec.content);
    else renderMarked(raw, dec.content, perField ? ranking : [plainSep], endFound ? end : '');

    const endInfo = $('#dec-end-info');
    endInfo.hidden = !end;
    endInfo.className = 'end-info ' + (endFound ? 'ok' : 'missing');
    endInfo.textContent = endFound
      ? '✓ Eindteken ' + describeSep(end) + ' gevonden: het einde van de code is bereikt.'
      : '⚠ Eindteken ' + describeSep(end) + ' ontbreekt: de code is mogelijk niet compleet of afgekapt.';

    const list = $('#dec-fields');
    list.textContent = '';
    let group = 0;
    fields.forEach((f, i) => {
      const li = document.createElement('li');
      li.className = 'dec-field' + (grouped && group % 2 ? ' grp-alt' : '');
      const num = document.createElement('span');
      num.className = 'dec-num';
      num.textContent = i + 1;
      const name = document.createElement('input');
      name.className = 'input dec-name';
      name.placeholder = f.key || 'Veld ' + (i + 1);
      name.setAttribute('aria-label', 'Naam van veld ' + (i + 1));
      if (fixed) { name.value = f.key; name.disabled = true; } else { name.value = keepNames[i] || ''; }
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'icon-btn dec-copy';
      copyBtn.title = 'Kopieer deze waarde';
      copyBtn.setAttribute('aria-label', 'Kopieer veld ' + (i + 1));
      copyBtn.innerHTML = COPY_ICON;
      copyBtn.addEventListener('click', (e) => { e.stopPropagation(); copy(f.value); });
      const value = document.createElement('div');
      value.className = 'dec-value' + (f.value ? '' : ' empty');
      if (f.value) renderTokens(value, f.value); else value.textContent = '(leeg)';
      li.append(num, name, copyBtn, value);
      li.addEventListener('click', (e) => {
        if (e.target.closest('input, button')) return;
        li.classList.toggle('open');
        highlightField(i);
      });
      name.addEventListener('focus', () => highlightField(i));
      const rank = f.after ? ranking.indexOf(f.after) : -1;
      if (f.note) {
        const note = document.createElement('div');
        note.className = 'dec-note';
        note.textContent = f.note;
        li.appendChild(note);
      }
      list.appendChild(li);
      if (grouped && rank > 0) {
        const div = document.createElement('li');
        div.className = 'dec-divider sc-' + (rank % 4);
        const label = document.createElement('span');
        label.textContent = describeSep(f.after);
        div.appendChild(label);
        list.appendChild(div);
        group++;
      }
    });
    if (end && fields.length && !fixed) {
      const li = document.createElement('li');
      li.className = 'dec-endrow ' + (endFound ? 'ok' : 'missing');
      li.textContent = endFound ? 'Einde van de code ' : 'Geen eindteken gevonden';
      if (endFound) {
        const chip = document.createElement('span');
        chip.className = 'sepmark endmark';
        appendTokens(chip, end);
        li.appendChild(chip);
      }
      list.appendChild(li);
    }
    if (grouped) {
      $('#dec-info').textContent = fields.length + ' velden, gesplitst op ' + quoteSep(ranking[0]) + ', in groepen gescheiden door ' +
        ranking.slice(1).map(quoteSep).join(' en ') + '.';
    }
    $('#dec-tools').hidden = fields.length <= 10;
    list.classList.toggle('compact', $('#dec-compact').checked);
    $('#dec-settings-sum').textContent = '· ' + settingsSummary(mode, ranking, end);
    applyDecFilter();
    unpackFields(fields);
  }

  // Velden die zelf gecodeerd zijn (bijv. ORD123|H4sI…|Utrecht): uitpakken en onder het veld tonen.
  let unpackRun = 0;
  async function unpackFields(fields) {
    const run = ++unpackRun;
    if (fields.length < 2) return;
    const rows = document.querySelectorAll('#dec-fields .dec-field');
    let found = 0;
    for (let i = 0; i < fields.length; i++) {
      const value = fields[i].value || '';
      if (value.length < 8) continue;
      const r = await Unpack.auto(value);
      if (run !== unpackRun) return;
      if (!r || !rows[i]) continue;
      found++;
      rows[i].appendChild(decodedRow(r));
    }
    if (found && run === unpackRun) {
      const info = $('#dec-info');
      info.textContent += ' ' + (found === 1 ? '1 veld is' : found + ' velden zijn') + ' uitgepakt.';
    }
  }

  function decodedRow(r) {
    const box = document.createElement('div');
    box.className = 'dec-decoded';
    const head = document.createElement('div');
    head.className = 'dec-decoded-head';
    head.textContent = '🔓 ' + r.steps.map(Unpack.stepLabel).join(' → ');
    const val = document.createElement('div');
    val.className = 'dec-decoded-value';
    const text = r.text !== undefined ? r.text : Unpack.hexOf(r.bytes);
    if (r.text !== undefined) renderTokens(val, text); else val.textContent = Unpack.hexOf(r.bytes, 200);
    const actions = document.createElement('div');
    actions.className = 'row wrap';
    const copyBtn = smallBtn(r.text !== undefined ? 'Kopieer' : 'Kopieer hex', (e) => { e.stopPropagation(); copy(text); });
    actions.appendChild(copyBtn);
    if (r.text !== undefined) {
      actions.appendChild(smallBtn('Ontleed', (e) => {
        e.stopPropagation();
        const back = { content: dec.unpack ? dec.unpack.original : dec.content };
        openDecoder(r.text, { unpack: null, back });
      }));
    }
    box.append(head, val, actions);
    return box;
  }

  const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>';

  // Korte samenvatting van de splitsing, zichtbaar als de instellingen ingeklapt zijn.
  function settingsSummary(mode, ranking, end) {
    let txt;
    if (mode === 'known') txt = 'herkend: ' + dec.known.label;
    else if (mode === 'gs1') txt = 'GS1';
    else if (mode === 'none') txt = 'niet gesplitst';
    else if (mode === 'multi' || mode === 'template') txt = ranking.length ? ranking.map(shortSep).join(' ') : 'geen tekens gekozen';
    else { const sep = currentSeparator(); txt = sep ? shortSep(sep) : 'niet gesplitst'; }
    if (end) txt += ' · eindteken ' + shortSep(end);
    return txt;
  }

  function quoteSep(sep) {
    const short = shortSep(sep);
    return short.length === 1 ? '"' + short + '"' : short;
  }

  function shortSep(sep) {
    const known = Decoder.SEPARATORS.find((s) => s.value === sep);
    if (known) return known.label.split(' (')[0];
    return Decoder.tokens(sep).map((t) => t.ctrl || t.text).join('');
  }

  // Licht een veld op in de ruwe inhoud.
  function highlightField(i) {
    const raw = $('#dec-raw');
    raw.querySelectorAll('.seg.on').forEach((el) => el.classList.remove('on'));
    const seg = raw.querySelector('.seg[data-i="' + i + '"]');
    if (!seg) return;
    seg.classList.add('on');
    if ($('#dec-raw-box').open) seg.scrollIntoView({ block: 'nearest' });
  }

  // Zoeken en lege velden verbergen, zonder de lijst opnieuw op te bouwen.
  function applyDecFilter() {
    const q = $('#dec-filter').value.trim().toLowerCase();
    const hideEmpty = $('#dec-hide-empty').checked;
    const rows = document.querySelectorAll('#dec-fields .dec-field');
    let shown = 0;
    rows.forEach((li, i) => {
      const f = (dec.fields || [])[i] || { value: '' };
      const nameEl = li.querySelector('.dec-name');
      const name = (nameEl.value || nameEl.placeholder || '').toLowerCase();
      const hit = !q || name.includes(q) || f.value.toLowerCase().includes(q) || String(i + 1) === q;
      const visible = hit && !(hideEmpty && !f.value);
      li.hidden = !visible;
      if (visible) shown++;
    });
    const filtering = !!q || hideEmpty;
    document.querySelectorAll('#dec-fields .dec-divider').forEach((d) => { d.hidden = filtering; });
    const info = $('#dec-filter-info');
    info.hidden = shown === rows.length;
    info.textContent = shown + ' van de ' + rows.length + ' velden zichtbaar.';
  }

  function describeSep(sep) {
    const known = Decoder.SEPARATORS.find((s) => s.value === sep);
    if (known) return known.label;
    const shown = Decoder.tokens(sep).map((t) => t.ctrl ? '<' + t.ctrl + '>' : t.text).join('');
    return '"' + shown + '"';
  }

  function fillTemplateSelect() {
    const sel = $('#dec-template');
    sel.textContent = '';
    sel.add(new Option('Geen (nieuw sjabloon)', ''));
    for (const t of dec.templates) {
      const fits = Decoder.matchesTemplate(t, dec.content);
      sel.add(new Option(t.name + (fits ? ' ✓ past' : ''), t.id));
    }
    sel.value = dec.template ? dec.template.id : '';
    $('#btn-dec-delete').hidden = !dec.template;
    $('#btn-dec-fill').hidden = !(dec.template && dec.template.mode !== 'gs1' && templateValues(dec.template, dec.content));
    $('#dec-tname').value = dec.template ? dec.template.name : '';
    $('#dec-prefix').value = dec.template ? (dec.template.prefix || '') : '';
    const fitting = dec.templates.filter((t) => Decoder.matchesTemplate(t, dec.content)).length;
    $('#dec-tpl-sum').textContent = dec.template ? '· ' + dec.template.name
      : fitting ? '· ' + fitting + ' passend' : '· opslaan voor codes met deze opbouw';
  }

  function applyTemplate(t) {
    dec.template = t;
    if (t) $('#dec-end').value = escapeSep(t.terminator || '');
    if (t && t.mode === 'gs1') {
      $('#dec-sep').value = 'gs1';
      $('#dec-kv').value = '';
      renderDecoder([]);
    } else if (t && Decoder.hasPerFieldSeparators(t)) {
      ensureTemplateOption();
      $('#dec-sep').value = 'template';
      $('#dec-kv').value = t.kv || '';
      renderDecoder(t.fieldNames || []);
    } else if (t) {
      const known = Decoder.SEPARATORS.find((s) => s.value === t.separator);
      $('#dec-sep').value = known ? known.id : 'custom';
      $('#dec-custom').value = known ? '' : escapeSep(t.separator);
      $('#dec-kv').value = t.kv || '';
      renderDecoder(t.fieldNames || []);
    }
    fillTemplateSelect();
  }

  function ensureTemplateOption() {
    const sel = $('#dec-sep');
    if (!Array.from(sel.options).some((o) => o.value === 'template')) {
      sel.add(new Option('Volgens sjabloon (teken per veld)', 'template'), 1);
    }
  }

  // Gecodeerde of gecomprimeerde inhoud: eerst uitpakken (tenzij het origineel gevraagd is).
  // dec.unpack = { original, steps, text?, bytes?, showing: 'decoded' | 'original' }
  async function openDecoder(content, opts) {
    opts = opts || {};
    content = content || '';
    if (opts.unpack !== undefined) {
      dec.unpack = opts.unpack;
    } else {
      const r = await Unpack.auto(content);
      dec.unpack = r ? { original: content, steps: r.steps, text: r.text, bytes: r.bytes, showing: r.text !== undefined ? 'decoded' : 'original' } : null;
    }
    if (dec.unpack && dec.unpack.showing === 'decoded') content = dec.unpack.text;
    dec.back = opts.back || null;
    $('#dec-back').hidden = !dec.back;
    renderUnpack();
    dec.content = content;
    dec.templates = await DB.templates();
    dec.known = Decoder.parseKnown(dec.content);
    const gs1 = Decoder.parseGs1(dec.content);
    fillSeparatorSelect(!!gs1);
    $('#dec-custom').value = '';
    $('#dec-multi-custom').value = '';
    $('#dec-kv').value = '';
    $('#dec-end').value = '';
    $('#dec-hex').checked = false;
    const t = Decoder.findTemplate(dec.templates, dec.content);
    if (t) {
      applyTemplate(t);
    } else {
      dec.template = null;
      // Volgorde: GS1, een bekende soort code, meerdere scheidingstekens, één scheidingsteken.
      // Gecodeerde inhoud die niet uitgepakt getoond wordt, heeft geen zinnige splitsing.
      const encoded = !!(dec.unpack && dec.unpack.showing === 'original');
      const multi = gs1 || dec.known || encoded ? [] : Decoder.detectSeparators(dec.content);
      if (multi.length) renderMultiChips(multi.map((s) => s.id));
      const endGuess = gs1 || dec.known || encoded ? '' : Decoder.detectTerminator(dec.content);
      // Alleen als eindteken gebruiken als er echt gesplitst wordt.
      if (endGuess && (multi.length || Decoder.detectSeparator(dec.content.slice(0, -1)))) $('#dec-end').value = escapeSep(endGuess);
      $('#dec-sep').value = encoded ? 'none' : gs1 ? 'gs1' : dec.known ? 'known' : multi.length ? 'multi' : 'auto';
      renderDecoder([]);
      if (multi.length) $('#dec-info').textContent = 'Vanzelf herkend: ' + $('#dec-info').textContent;
      fillTemplateSelect();
    }
    $('#dec-filter').value = '';
    const pref = localStorage.getItem('qrkluis-dec-compact');
    $('#dec-compact').checked = pref === null ? (dec.fields || []).length > 8 : pref === '1';
    $('#dec-fields').classList.toggle('compact', $('#dec-compact').checked);
    $('#dec-raw-box').open = dec.content.length <= 120 && !['known', 'gs1'].includes($('#dec-sep').value);
    // Instellingen alleen open als er nog niets gesplitst is.
    $('#dec-settings').open = (dec.fields || []).length <= 1 && !['known', 'gs1'].includes($('#dec-sep').value);
    $('#dec-tpl-box').open = false;
    applyDecFilter();
    stopCamera();
    if (!decDialog.open) decDialog.showModal();
  }

  function renderUnpack() {
    const u = dec.unpack;
    const box = $('#dec-unpack');
    box.hidden = !u;
    fillUnpackSelect();
    if (!u) return;
    const steps = u.steps.map(Unpack.stepLabel).join(' → ');
    $('#dec-unpack-steps').textContent = steps;
    const hexEl = $('#dec-unpack-hex');
    hexEl.hidden = !u.bytes;
    $('#btn-unpack-copy').hidden = !u.bytes;
    const toggle = $('#btn-unpack-toggle');
    toggle.hidden = !!u.bytes;
    box.classList.toggle('binary', !!u.bytes);
    if (u.bytes) {
      $('#dec-unpack-title').textContent = 'Uitgepakt naar binaire data (' + u.bytes.length + ' bytes):';
      hexEl.textContent = Unpack.hexOf(u.bytes, 400);
    } else if (u.showing === 'decoded') {
      $('#dec-unpack-title').textContent = '🔓 Uitgepakt:';
      toggle.textContent = 'Origineel tonen';
    } else {
      $('#dec-unpack-title').textContent = '🔒 Gecodeerde inhoud:';
      toggle.textContent = 'Uitpakken';
    }
  }

  function fillUnpackSelect() {
    const sel = $('#dec-unpack-method');
    sel.textContent = '';
    sel.add(new Option('Automatisch', 'auto'));
    sel.add(new Option('Niet uitpakken', 'none'));
    for (const m of Unpack.METHODS) sel.add(new Option(m.label, m.id));
    const u = dec.unpack;
    sel.value = !u ? 'auto' : u.manual ? u.manual : u.showing === 'original' && u.text !== undefined ? 'none' : 'auto';
  }

  $('#btn-dec-back').addEventListener('click', () => dec.back && openDecoder(dec.back.content));

  $('#btn-unpack-toggle').addEventListener('click', () => {
    const u = dec.unpack;
    if (!u || u.bytes) return;
    openDecoder(u.original, { unpack: { ...u, showing: u.showing === 'decoded' ? 'original' : 'decoded' } });
  });
  $('#btn-unpack-copy').addEventListener('click', () => dec.unpack && dec.unpack.bytes && copy(Unpack.hexOf(dec.unpack.bytes)));
  $('#dec-unpack-method').addEventListener('change', async () => {
    const method = $('#dec-unpack-method').value;
    const original = dec.unpack ? dec.unpack.original : dec.content;
    if (method === 'auto') { openDecoder(original); return; }
    if (method === 'none') {
      openDecoder(original, { unpack: dec.unpack && dec.unpack.text !== undefined ? { ...dec.unpack, showing: 'original' } : null });
      return;
    }
    const r = await Unpack.manual(original, method);
    if (!r) {
      toast('Uitpakken als ' + Unpack.stepLabel(method) + ' lukt niet');
      fillUnpackSelect();
      return;
    }
    openDecoder(original, { unpack: { original, steps: r.steps, text: r.text, bytes: r.bytes, manual: method, showing: r.text !== undefined ? 'decoded' : 'original' } });
  });

  $('#dec-sep').addEventListener('change', () => renderDecoder());
  $('#dec-custom').addEventListener('input', () => renderDecoder());
  $('#dec-multi-custom').addEventListener('input', () => renderDecoder());
  $('#dec-kv').addEventListener('input', () => renderDecoder());
  $('#dec-end').addEventListener('input', () => renderDecoder());
  $('#dec-hex').addEventListener('change', () => renderDecoder());
  $('#dec-filter').addEventListener('input', applyDecFilter);
  $('#dec-hide-empty').addEventListener('change', applyDecFilter);
  $('#dec-compact').addEventListener('change', () => {
    localStorage.setItem('qrkluis-dec-compact', $('#dec-compact').checked ? '1' : '0');
    $('#dec-fields').classList.toggle('compact', $('#dec-compact').checked);
  });
  $('#dec-template').addEventListener('change', () => {
    const t = dec.templates.find((x) => x.id === $('#dec-template').value) || null;
    if (t) applyTemplate(t); else { dec.template = null; fillTemplateSelect(); }
  });

  $('#btn-dec-save').addEventListener('click', async () => {
    const mode = $('#dec-sep').value;
    if (mode === 'known') { toast('Deze soort code wordt al vanzelf herkend'); return; }
    let sep = currentSeparator();
    let separators = [];
    if (mode === 'multi' || mode === 'template') {
      const after = (dec.fields || []).slice(0, -1).map((f) => f.after);
      if (!after.length) { toast('Er zijn geen velden om te splitsen'); return; }
      const counts = {};
      after.forEach((a) => { counts[a] = (counts[a] || 0) + 1; });
      sep = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      separators = after;
    }
    if (mode !== 'gs1' && !sep) { toast('Kies eerst een scheidingsteken'); return; }
    const name = $('#dec-tname').value.trim() || (dec.template ? dec.template.name : 'Sjabloon ' + (dec.templates.length + 1));
    const saved = await DB.saveTemplate({
      id: dec.template ? dec.template.id : undefined,
      name,
      mode: mode === 'gs1' ? 'gs1' : 'split',
      separator: mode === 'gs1' ? '' : sep,
      separators: separators.some((s) => s !== sep) ? separators : [],
      kv: mode === 'gs1' ? '' : $('#dec-kv').value,
      prefix: $('#dec-prefix').value,
      terminator: mode === 'gs1' ? '' : Decoder.unescapeSep($('#dec-end').value),
      fieldNames: mode === 'gs1' ? [] : currentNames(),
      fieldDefaults: dec.template ? (dec.template.fieldDefaults || []) : [],
    });
    loadTemplates();
    dec.templates = await DB.templates();
    dec.template = saved;
    fillTemplateSelect();
    toast('Sjabloon "' + saved.name + '" opgeslagen');
  });

  $('#btn-dec-fill').addEventListener('click', () => {
    if (!dec.template) return;
    const t = dec.template;
    const content = dec.content;
    const fromView = viewItem && viewItem.content === content ? viewItem : null;
    decDialog.close();
    openFill(content, { template: t, item: fromView, format: fromView ? fromView.format : lastFormat });
  });

  $('#btn-dec-delete').addEventListener('click', async () => {
    if (!dec.template || !confirm('Sjabloon "' + dec.template.name + '" verwijderen?')) return;
    await DB.removeTemplate(dec.template.id);
    loadTemplates();
    dec.templates = await DB.templates();
    dec.template = null;
    fillTemplateSelect();
    toast('Sjabloon verwijderd');
  });

  $('#btn-dec-copy').addEventListener('click', () => {
    const names = currentNames();
    const lines = (dec.fields || []).map((f, i) => (names[i] || f.key || 'Veld ' + (i + 1)) + ': ' + f.value);
    copy(lines.join('\n'));
  });

  $('#btn-dec-close').addEventListener('click', () => decDialog.close());
  decDialog.addEventListener('click', (e) => { if (e.target === decDialog) decDialog.close(); });
  decDialog.addEventListener('close', afterDialogClose);

  // ---------- Detail / bewerken ----------

  const dialog = $('#detail');
  let detailId = null;
  let returnToView = false;

  function refreshDetailQr() {
    const content = $('#detail-content').value;
    renderQrInto($('#detail-qr'), content, 'M', $('#detail-format').value);
    const href = QR.openableHref(content);
    const open = $('#btn-detail-open');
    open.hidden = !href;
    if (href) open.href = href;
  }

  async function openDetail(id, backToView) {
    returnToView = !!backToView;
    const item = await DB.get(id);
    if (!item) return;
    detailId = id;
    $('#detail-title').value = item.title || '';
    $('#detail-content').value = item.content;
    $('#detail-notes').value = item.notes || '';
    $('#detail-fav').checked = !!item.favorite;
    $('#detail-format').value = item.format === 'datamatrix' ? 'datamatrix' : 'qr';
    await QR.ready(item.format);
    $('#detail-meta').textContent = metaText(item);
    refreshDetailQr();
    stopCamera();
    if (!dialog.open) dialog.showModal();
  }

  // ---------- Bekijken ----------

  const viewDialog = $('#view');
  let viewItem = null;

  async function openView(id) {
    const item = await DB.get(id);
    if (!item) return;
    viewItem = item;
    await QR.ready(item.format);
    $('#view-title').textContent = item.title || QR.summary(item.content) || 'QR-code';
    renderQrInto($('#view-qr'), item.content, 'M', item.format);
    $('#view-kind').textContent = QR.KIND_LABELS[item.kind] || 'Tekst';
    showContent($('#view-content'), $('#btn-view-more'), item.content);
    $('#view-notes').textContent = item.notes || '';
    $('#view-notes').hidden = !item.notes;
    $('#view-meta').textContent = $('#detail-meta').textContent = metaText(item);
    setFavButton(item.favorite);
    $('#btn-view-import-tpl').hidden = !Decoder.isTemplateCode(item.content);
    $('#btn-view-fill').hidden = !fillTemplateFor(item.content);
    const href = QR.openableHref(item.content);
    const open = $('#btn-view-open');
    open.hidden = !href;
    if (href) open.href = href;
    stopCamera();
    if (!viewDialog.open) viewDialog.showModal();
  }

  function setFavButton(on) {
    const b = $('#btn-view-fav');
    b.textContent = on ? '★' : '☆';
    b.setAttribute('aria-pressed', on);
    b.setAttribute('aria-label', on ? 'Uit favorieten halen' : 'Favoriet maken');
  }

  function metaText(item) {
    return (item.source === 'created' ? 'Gemaakt' : 'Gescand') + ' op ' + dateFmt.format(item.createdAt) +
      (item.updatedAt !== item.createdAt ? ' · bewerkt op ' + dateFmt.format(item.updatedAt) : '');
  }

  $('#btn-view-close').addEventListener('click', () => viewDialog.close());
  viewDialog.addEventListener('click', (e) => { if (e.target === viewDialog) viewDialog.close(); });
  viewDialog.addEventListener('close', afterDialogClose);
  $('#btn-view-copy').addEventListener('click', () => viewItem && copy(viewItem.content));
  $('#btn-view-download').addEventListener('click', () => {
    if (viewItem) downloadPng(viewItem.content, viewItem.title || QR.summary(viewItem.content), 'M', viewItem.format);
  });
  $('#btn-view-fav').addEventListener('click', async () => {
    if (!viewItem) return;
    viewItem = await DB.update(viewItem.id, { favorite: !viewItem.favorite });
    setFavButton(viewItem.favorite);
    toast(viewItem.favorite ? 'Toegevoegd aan favorieten' : 'Uit favorieten gehaald');
    renderVault();
    if (currentTab === 'scan') renderFavorites();
  });
  $('#btn-view-decode').addEventListener('click', () => viewItem && openDecoder(viewItem.content));
  $('#btn-view-fill').addEventListener('click', () => {
    if (!viewItem) return;
    const item = viewItem;
    viewDialog.close();
    openFill(item.content, { item, format: item.format });
  });
  $('#btn-view-import-tpl').addEventListener('click', () => viewItem && importTemplateCode(viewItem.content));
  $('#btn-view-edit').addEventListener('click', () => {
    if (!viewItem) return;
    const id = viewItem.id;
    viewDialog.close();
    openDetail(id, true);
  });

  // Camera weer aanzetten als er geen venster meer open is.
  function afterDialogClose() {
    setTimeout(() => {
      if ([dialog, viewDialog, decDialog, $('#tpl-editor'), $('#tpl-qr'), $('#fill'), $('#help'), $('#link')].some((d) => d.open)) return;
      if (currentTab === 'scan') { renderFavorites(); autoStartCamera(); }
    }, 0);
  }

  $('#detail-content').addEventListener('input', refreshDetailQr);
  $('#detail-format').addEventListener('change', async () => {
    await QR.ready($('#detail-format').value);
    refreshDetailQr();
  });
  $('#btn-detail-close').addEventListener('click', () => {
    dialog.close();
    if (returnToView) openView(detailId);
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', afterDialogClose);

  $('#detail-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = $('#detail-content').value;
    if (!content.trim()) { toast('Inhoud mag niet leeg zijn'); return; }
    await DB.update(detailId, {
      title: $('#detail-title').value.trim(),
      content,
      notes: $('#detail-notes').value,
      favorite: $('#detail-fav').checked,
      format: $('#detail-format').value,
      kind: QR.detectKind(content),
    });
    dialog.close();
    toast('Wijzigingen opgeslagen');
    renderVault();
    if (returnToView) openView(detailId);
    if (currentTab === 'history') renderHistory();
  });

  $('#btn-detail-copy').addEventListener('click', () => copy($('#detail-content').value));
  $('#btn-detail-download').addEventListener('click', () => {
    const content = $('#detail-content').value;
    if (content) downloadPng(content, $('#detail-title').value || QR.summary(content), 'M', $('#detail-format').value);
  });
  $('#btn-detail-delete').addEventListener('click', async () => {
    if (!confirm('Deze QR-code verwijderen uit je kluis?')) return;
    await DB.remove(detailId);
    dialog.close();
    toast('Verwijderd');
    renderVault();
  });

  // ---------- Maken ----------

  const FIELDS = {
    text: [{ name: 'text', label: 'Tekst', type: 'textarea', placeholder: 'Typ je tekst' }],
    url: [{ name: 'url', label: 'Link', type: 'url', placeholder: 'https://voorbeeld.nl' }],
    wifi: [
      { name: 'ssid', label: 'Netwerknaam (SSID)', type: 'text' },
      { name: 'password', label: 'Wachtwoord', type: 'text' },
      { name: 'enc', label: 'Beveiliging', type: 'select', options: [['WPA', 'WPA/WPA2/WPA3'], ['WEP', 'WEP'], ['nopass', 'Geen']] },
      { name: 'hidden', label: 'Verborgen netwerk', type: 'checkbox' },
    ],
    email: [
      { name: 'to', label: 'E-mailadres', type: 'email', placeholder: 'naam@voorbeeld.nl' },
      { name: 'subject', label: 'Onderwerp', type: 'text' },
      { name: 'body', label: 'Bericht', type: 'textarea' },
    ],
    tel: [{ name: 'number', label: 'Telefoonnummer', type: 'tel', placeholder: '+31 6 12345678' }],
    sms: [
      { name: 'number', label: 'Telefoonnummer', type: 'tel', placeholder: '+31 6 12345678' },
      { name: 'body', label: 'Bericht', type: 'textarea' },
    ],
  };

  // Velden voor de gekozen soort, of voor een eigen sjabloon.
  function createFieldsFor(kind) {
    if (!kind.startsWith('tpl:')) return FIELDS[kind] || FIELDS.text;
    const t = templateById(kind.slice(4));
    if (!t) return FIELDS.text;
    return (t.fieldNames || []).map((n, i) => ({
      name: 'f' + i, label: n || 'Veld ' + (i + 1), type: 'text', value: (t.fieldDefaults || [])[i] || '',
    }));
  }

  function renderCreateFields() {
    const kind = $('#create-kind').value;
    const wrap = $('#create-fields');
    wrap.textContent = '';
    for (const f of createFieldsFor(kind)) {
      const label = document.createElement('label');
      label.className = f.type === 'checkbox' ? 'check' : 'field';
      let input;
      if (f.type === 'textarea') {
        input = document.createElement('textarea');
        input.rows = 3;
      } else if (f.type === 'select') {
        input = document.createElement('select');
        for (const [v, t] of f.options) input.add(new Option(t, v));
      } else {
        input = document.createElement('input');
        input.type = f.type;
      }
      input.name = f.name;
      if (f.type !== 'checkbox') input.className = 'input';
      if (f.placeholder) input.placeholder = f.placeholder;
      if (f.value) input.value = f.value;
      if (f.type === 'checkbox') {
        label.append(input, ' ' + f.label);
      } else {
        const span = document.createElement('span');
        span.textContent = f.label;
        label.append(span, input);
      }
      wrap.appendChild(label);
    }
    updateCreatePreview();
  }

  let createPayload = '';
  function readCreateForm() {
    const data = {};
    $('#create-fields').querySelectorAll('[name]').forEach((el) => {
      data[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return data;
  }

  function updateCreatePreview() {
    const kind = $('#create-kind').value;
    const tpl = kind.startsWith('tpl:') ? templateById(kind.slice(4)) : null;
    if (tpl) {
      const data = readCreateForm();
      createPayload = Decoder.buildFromTemplate(tpl, (tpl.fieldNames || []).map((n, i) => data['f' + i] || ''));
    } else {
      createPayload = QR.buildPayload(kind, readCreateForm());
    }
    const format = $('#create-format').value;
    $('#create-ecl-field').hidden = format === 'datamatrix';
    const ok = renderQrInto($('#create-preview'), createPayload, $('#create-ecl').value, format);
    $('#btn-create-save').disabled = !ok;
    $('#btn-create-download').disabled = !ok;
    $('#btn-create-share').disabled = !ok;
  }

  $('#create-kind').addEventListener('change', renderCreateFields);
  $('#create-ecl').addEventListener('change', updateCreatePreview);
  $('#create-format').addEventListener('change', async () => {
    await QR.ready($('#create-format').value);
    updateCreatePreview();
  });
  $('#create-form').addEventListener('input', (e) => {
    if (!['create-kind', 'create-ecl', 'create-format'].includes(e.target.id)) updateCreatePreview();
  });
  $('#create-form').addEventListener('submit', (e) => e.preventDefault());

  function createTitle() {
    const kind = $('#create-kind').value;
    const f = readCreateForm();
    if (kind === 'wifi') return 'Wifi ' + (f.ssid || '');
    if (kind.startsWith('tpl:')) {
      const t = templateById(kind.slice(4));
      return t ? t.name + (f.f1 || f.f0 ? ' ' + (f.f1 || f.f0) : '') : '';
    }
    return '';
  }

  $('#btn-create-save').addEventListener('click', async () => {
    if (!createPayload) return;
    const item = await DB.add({
      content: createPayload,
      kind: QR.detectKind(createPayload),
      source: 'created',
      format: $('#create-format').value,
      title: createTitle(),
    });
    toast('Opgeslagen in je kluis');
    showTab('vault');
    openDetail(item.id);
  });

  $('#btn-create-download').addEventListener('click', () => {
    if (createPayload) downloadPng(createPayload, createTitle() || QR.summary(createPayload), $('#create-ecl').value, $('#create-format').value);
  });

  if (navigator.canShare) {
    $('#btn-create-share').hidden = false;
    $('#btn-create-share').addEventListener('click', () => {
      if (!createPayload) return;
      QR.toCanvas(createPayload, { size: 1024, ecl: $('#create-ecl').value, format: $('#create-format').value }).toBlob(async (blob) => {
        const file = new File([blob], 'qr-code.png', { type: 'image/png' });
        try {
          if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'QR-code' });
          else await navigator.share({ text: createPayload });
        } catch (e) { /* geannuleerd */ }
      });
    });
  }

  // ---------- Sjablonen: beheren, codes maken en delen ----------

  let allTemplates = [];

  async function loadTemplates() {
    allTemplates = await DB.templates();
    renderTemplates();
    refreshKindSelect();
    return allTemplates;
  }

  function templateById(id) {
    return allTemplates.find((t) => t.id === id) || null;
  }

  function renderTemplates() {
    const list = $('#tpl-list');
    list.textContent = '';
    $('#tpl-empty').hidden = allTemplates.length > 0;
    for (const t of allTemplates) {
      const li = document.createElement('li');
      li.className = 'tpl-item';
      const name = document.createElement('div');
      name.className = 'tpl-item-name';
      name.textContent = t.name;
      const sub = document.createElement('div');
      sub.className = 'muted small';
      sub.textContent = t.mode === 'gs1'
        ? 'GS1'
        : (t.fieldNames || []).length + ' velden · ' + (Decoder.hasPerFieldSeparators(t) ? 'teken per veld' : sepLabel(t.separator)) + (t.kv ? ' · sleutel' + t.kv + 'waarde' : '') + (t.terminator ? ' · eindteken ' + escapeSep(t.terminator) : '');
      const actions = document.createElement('div');
      actions.className = 'hist-actions';
      if (t.mode !== 'gs1') actions.appendChild(smallBtn('Code maken', () => useTemplate(t.id), 'primary'));
      actions.appendChild(smallBtn('Bewerken', () => openTemplateEditor(t)));
      actions.appendChild(smallBtn('Delen als QR', () => openTemplateQr(t)));
      li.append(name, sub, actions);
      list.appendChild(li);
    }
  }

  function sepLabel(sep) {
    if (!sep) return 'niet gesplitst';
    const known = Decoder.SEPARATORS.find((s) => s.value === sep);
    if (known) return known.label;
    const shown = Decoder.tokens(sep).map((t) => t.ctrl ? '<' + t.ctrl + '>' : t.text).join('');
    return '"' + shown + '"';
  }

  // Soort-keuze in Maken: vaste soorten plus de eigen sjablonen.
  function refreshKindSelect() {
    const sel = $('#create-kind');
    const current = sel.value;
    sel.querySelectorAll('optgroup').forEach((g) => g.remove());
    const usable = allTemplates.filter((t) => t.mode !== 'gs1');
    if (usable.length) {
      const group = document.createElement('optgroup');
      group.label = 'Mijn sjablonen';
      for (const t of usable) group.appendChild(new Option(t.name, 'tpl:' + t.id));
      sel.appendChild(group);
    }
    const stillThere = Array.from(sel.options).some((o) => o.value === current);
    sel.value = stillThere ? current : 'text';
    if (!stillThere || current.startsWith('tpl:')) renderCreateFields();
  }

  function useTemplate(id) {
    $('#create-kind').value = 'tpl:' + id;
    renderCreateFields();
    $('#create-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const first = $('#create-fields input');
    if (first) first.focus();
  }

  // ----- Gegevens aanpassen volgens een sjabloon -----
  // Alleen de velden, in groepen; de instellingen van het sjabloon blijven buiten beeld.

  const fillDialog = $('#fill');
  const fill = { template: null, item: null, format: 'qr', original: [], payload: '' };

  // Waarden van de velden, of null als de inhoud niet op het sjabloon past.
  function templateValues(t, content) {
    if (!t || t.mode === 'gs1' || Decoder.isTemplateCode(content)) return null;
    const f = Decoder.splitTemplate(content, t) || (t.terminator && Decoder.splitTemplate(content, { ...t, terminator: '' }));
    return f ? f.map((x) => x.value) : null;
  }

  function fillTemplateFor(content) {
    const t = Decoder.findTemplate(allTemplates.filter((x) => x.mode !== 'gs1'), content);
    return t && templateValues(t, content) ? t : null;
  }

  // Velden in groepen: een nieuwe groep begint na elk teken dat niet de hoofdscheiding is.
  function templateGroups(t) {
    const n = (t.fieldNames || []).length;
    const seps = [];
    for (let i = 0; i < n - 1; i++) seps.push(Decoder.sepAt(t, i));
    const ranking = separatorRanking(seps.map((after) => ({ after })));
    const groups = [{ fields: [], sep: '' }];
    for (let i = 0; i < n; i++) {
      groups[groups.length - 1].fields.push(i);
      const rank = i < n - 1 ? ranking.indexOf(seps[i]) : -1;
      if (rank > 0) groups.push({ fields: [], sep: seps[i], rank });
    }
    return groups;
  }

  async function openFill(content, opts) {
    const t = (opts && opts.template) || fillTemplateFor(content);
    const values = t && templateValues(t, content);
    if (!values) { toast('Deze code past niet op een sjabloon'); return; }
    fill.template = t;
    fill.item = (opts && opts.item) || null;
    fill.format = (opts && opts.format) || 'qr';
    fill.original = values;
    await QR.ready(fill.format);
    $('#fill-title').textContent = 'Gegevens aanpassen';
    $('#fill-sub').textContent = 'Sjabloon "' + t.name + '"' + (fill.item ? ' · ' + (fill.item.title || QR.summary(fill.item.content)) : '');
    $('#btn-fill-save').hidden = !fill.item;
    $('#btn-fill-new').classList.toggle('primary', !fill.item);
    $('#btn-fill-new').classList.toggle('ghost', !!fill.item);
    renderFillForm(values);
    stopCamera();
    if (!fillDialog.open) fillDialog.showModal();
  }

  function renderFillForm(values) {
    const t = fill.template;
    const form = $('#fill-form');
    form.textContent = '';
    const groups = templateGroups(t);
    groups.forEach((g, gi) => {
      if (g.sep) {
        const div = document.createElement('div');
        div.className = 'dec-divider sc-' + (g.rank % 4);
        const label = document.createElement('span');
        label.textContent = describeSep(g.sep);
        div.appendChild(label);
        form.appendChild(div);
      }
      const box = document.createElement('fieldset');
      box.className = 'fill-group' + (groups.length > 1 && gi % 2 ? ' grp-alt' : '');
      if (groups.length > 1) {
        const legend = document.createElement('legend');
        legend.textContent = 'Groep ' + (gi + 1);
        box.appendChild(legend);
      }
      for (const i of g.fields) {
        const label = document.createElement('label');
        label.className = 'field';
        const span = document.createElement('span');
        span.textContent = (t.fieldNames || [])[i] || 'Veld ' + (i + 1);
        const input = document.createElement('input');
        input.className = 'input';
        input.name = 'f' + i;
        input.value = values[i] || '';
        label.append(span, input);
        box.appendChild(label);
      }
      form.appendChild(box);
    });
    updateFill();
  }

  function fillValues() {
    return (fill.template.fieldNames || []).map((n, i) => {
      const el = $('#fill-form').querySelector('[name="f' + i + '"]');
      return el ? el.value : '';
    });
  }

  function updateFill() {
    const values = fillValues();
    fill.payload = Decoder.buildFromTemplate(fill.template, values);
    const ok = renderQrInto($('#fill-qr'), fill.payload, 'M', fill.format);
    const changed = values.filter((v, i) => v !== (fill.original[i] || '')).length;
    $('#fill-form').querySelectorAll('input').forEach((el, i) => el.classList.toggle('changed', el.value !== (fill.original[i] || '')));
    $('#fill-changed').textContent = changed ? changed + (changed === 1 ? ' veld' : ' velden') + ' aangepast.' : 'Nog niets aangepast.';
    $('#btn-fill-save').disabled = !ok || !changed;
    $('#btn-fill-new').disabled = !ok;
    // Een scheidingsteken in een waarde zou de opbouw breken.
    const used = new Set([fill.template.separator, ...(fill.template.separators || []), fill.template.terminator].filter(Boolean));
    const bad = values.some((v) => Array.from(used).some((s) => v.includes(s)));
    if (bad) $('#fill-changed').textContent = '⚠ Een waarde bevat een scheidingsteken of het eindteken. Daardoor klopt de opbouw van de code niet meer.';
  }

  $('#fill-form').addEventListener('input', updateFill);
  $('#fill-form').addEventListener('submit', (e) => e.preventDefault());
  $('#btn-fill-close').addEventListener('click', () => fillDialog.close());
  fillDialog.addEventListener('close', afterDialogClose);
  $('#btn-fill-reset').addEventListener('click', () => renderFillForm(fill.original));
  $('#btn-fill-copy').addEventListener('click', () => fill.payload && copy(fill.payload));
  $('#btn-fill-save').addEventListener('click', async () => {
    if (!fill.item || !fill.payload) return;
    const item = await DB.update(fill.item.id, { content: fill.payload, kind: QR.detectKind(fill.payload) });
    fillDialog.close();
    toast('Wijzigingen opgeslagen');
    renderVault();
    openView(item.id);
  });
  $('#btn-fill-new').addEventListener('click', async () => {
    if (!fill.payload) return;
    const v = fillValues();
    const item = await DB.add({
      content: fill.payload,
      kind: QR.detectKind(fill.payload),
      source: 'created',
      format: fill.format,
      title: fill.template.name + (v[1] || v[0] ? ' ' + (v[1] || v[0]) : ''),
    });
    fillDialog.close();
    toast('Opgeslagen in je kluis');
    showTab('vault');
    openView(item.id);
  });

  // ----- Sjabloon bewerken -----

  const tplDialog = $('#tpl-editor');
  let tplEditing = null;

  function fillTplSepSelect() {
    const sel = $('#tpl-sep');
    if (sel.options.length) return;
    for (const s of Decoder.SEPARATORS) sel.add(new Option(s.label, s.id));
    sel.add(new Option('Eigen teken…', 'custom'));
  }

  function tplSeparator() {
    const v = $('#tpl-sep').value;
    if (v === 'custom') return Decoder.unescapeSep($('#tpl-custom').value);
    const s = Decoder.SEPARATORS.find((x) => x.id === v);
    return s ? s.value : '';
  }

  function fillSepOptions(sel, withDefault) {
    if (withDefault) sel.add(new Option('Standaard', ''));
    for (const s of Decoder.SEPARATORS) sel.add(new Option(s.label, s.id));
  }

  // Toont onzichtbare tekens als \x1D enz., zodat ze in een tekstvak passen.
  function escapeSep(sep) {
    return Array.from(sep, (ch) => {
      const c = ch.codePointAt(0);
      if (ch === '\\') return '\\\\';
      if (ch === '\t') return '\\t';
      if (ch === '\n') return '\\n';
      if (c < 0x20 || c === 0x7f) return '\\x' + c.toString(16).padStart(2, '0').toUpperCase();
      return ch;
    }).join('');
  }

  function addTplField(name, def, sepAfter) {
    const li = document.createElement('li');
    li.className = 'tpl-field';
    const num = document.createElement('span');
    num.className = 'dec-num';
    const n = document.createElement('input');
    n.className = 'input tpl-fname';
    n.placeholder = 'Naam';
    n.value = name || '';
    n.setAttribute('aria-label', 'Naam van het veld');
    const d = document.createElement('input');
    d.className = 'input tpl-fdef';
    d.placeholder = 'Vaste waarde';
    d.value = def || '';
    d.setAttribute('aria-label', 'Vaste waarde');
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'icon-btn';
    rm.textContent = '✕';
    rm.setAttribute('aria-label', 'Veld verwijderen');
    rm.addEventListener('click', () => { li.remove(); renumberTplFields(); updateTplExample(); });
    const sepRow = document.createElement('label');
    sepRow.className = 'tpl-field-sep';
    const sepSel = document.createElement('select');
    sepSel.className = 'input tpl-fsep';
    fillSepOptions(sepSel, true);
    const known = sepAfter && Decoder.SEPARATORS.find((s) => s.value === sepAfter);
    sepSel.add(new Option('Eigen…', 'custom'));
    const sepCustom = document.createElement('input');
    sepCustom.className = 'input mono tpl-fsep-custom';
    sepCustom.maxLength = 20;
    sepCustom.placeholder = 'bijv. :: of \\x1D';
    sepCustom.setAttribute('aria-label', 'Eigen scheidingsteken na dit veld');
    sepSel.value = known ? known.id : (sepAfter ? 'custom' : '');
    sepCustom.value = !known && sepAfter ? escapeSep(sepAfter) : '';
    sepCustom.hidden = sepSel.value !== 'custom';
    sepSel.addEventListener('change', () => { sepCustom.hidden = sepSel.value !== 'custom'; updateTplExample(); });
    sepRow.append('daarna:', sepSel, sepCustom);
    li.append(num, n, d, rm, sepRow);
    $('#tpl-fields').appendChild(li);
    renumberTplFields();
    return n;
  }

  function renumberTplFields() {
    document.querySelectorAll('#tpl-fields .dec-num').forEach((el, i) => { el.textContent = i + 1; });
  }

  function readTplForm() {
    const rows = Array.from(document.querySelectorAll('#tpl-fields .tpl-field'));
    return {
      name: $('#tpl-name').value.trim(),
      mode: 'split',
      separator: tplSeparator(),
      kv: $('#tpl-kv').value,
      prefix: $('#tpl-prefix').value,
      terminator: Decoder.unescapeSep($('#tpl-end').value),
      fieldNames: rows.map((r) => r.querySelector('.tpl-fname').value.trim()),
      fieldDefaults: rows.map((r) => r.querySelector('.tpl-fdef').value),
      separators: rows.slice(0, -1).map((r) => {
        const id = r.querySelector('.tpl-fsep').value;
        if (id === 'custom') return Decoder.unescapeSep(r.querySelector('.tpl-fsep-custom').value);
        const s = id && Decoder.SEPARATORS.find((x) => x.id === id);
        return s ? s.value : '';
      }),
    };
  }

  function updateTplExample() {
    $('#tpl-custom-wrap').hidden = $('#tpl-sep').value !== 'custom';
    const t = readTplForm();
    const values = t.fieldNames.map((n, i) => t.fieldDefaults[i] || '<' + (n || 'veld ' + (i + 1)) + '>');
    if (!values.length) { renderTokens($('#tpl-example'), '(nog geen velden)'); return; }
    const seps = values.slice(0, -1).map((v, i) => Decoder.sepAt(t, i));
    renderMarked($('#tpl-example'), Decoder.buildFromTemplate(t, values), separatorRanking(seps.map((after) => ({ after }))), t.terminator);
  }

  function openTemplateEditor(t) {
    fillTplSepSelect();
    tplEditing = t || null;
    $('#tpl-editor-title').textContent = t ? 'Sjabloon bewerken' : 'Nieuw sjabloon';
    $('#btn-tpl-delete').hidden = !t;
    $('#tpl-name').value = t ? t.name : '';
    const known = t && Decoder.SEPARATORS.find((s) => s.value === t.separator);
    $('#tpl-sep').value = !t ? 'pipe' : (known ? known.id : 'custom');
    $('#tpl-custom').value = t && !known ? escapeSep(t.separator) : '';
    $('#tpl-kv').value = t ? (t.kv || '') : '';
    $('#tpl-prefix').value = t ? (t.prefix || '') : '';
    $('#tpl-end').value = t ? escapeSep(t.terminator || '') : '';
    $('#tpl-fields').textContent = '';
    const names = t ? (t.fieldNames || []) : ['', ''];
    names.forEach((n, i) => addTplField(n, t && t.fieldDefaults ? t.fieldDefaults[i] : '',
      t && t.separators && t.separators[i] !== t.separator ? t.separators[i] : ''));
    const gs1 = t && t.mode === 'gs1';
    $('#tpl-form').querySelectorAll('.dec-options, #tpl-fields, #btn-tpl-addfield, #tpl-end-wrap').forEach((el) => { el.hidden = gs1; });
    updateTplExample();
    stopCamera();
    if (!tplDialog.open) tplDialog.showModal();
  }

  $('#btn-tpl-new').addEventListener('click', () => openTemplateEditor(null));
  $('#btn-tpl-close').addEventListener('click', () => tplDialog.close());
  $('#btn-tpl-addfield').addEventListener('click', () => { addTplField('', '').focus(); updateTplExample(); });
  $('#tpl-form').addEventListener('input', updateTplExample);
  $('#tpl-sep').addEventListener('change', updateTplExample);
  tplDialog.addEventListener('close', afterDialogClose);

  $('#tpl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = readTplForm();
    if (!t.name) { toast('Geef het sjabloon een naam'); return; }
    if (tplEditing && tplEditing.mode === 'gs1') {
      await DB.saveTemplate({ ...tplEditing, name: t.name, prefix: t.prefix });
    } else {
      if (!t.separator && t.fieldNames.length > 1) { toast('Kies een scheidingsteken'); return; }
      if (!t.fieldNames.length) { toast('Voeg minstens één veld toe'); return; }
      await DB.saveTemplate({ ...(tplEditing || {}), ...t });
    }
    tplDialog.close();
    toast('Sjabloon "' + t.name + '" opgeslagen');
    loadTemplates();
  });

  $('#btn-tpl-delete').addEventListener('click', async () => {
    if (!tplEditing || !confirm('Sjabloon "' + tplEditing.name + '" verwijderen?')) return;
    await DB.removeTemplate(tplEditing.id);
    tplDialog.close();
    toast('Sjabloon verwijderd');
    loadTemplates();
  });

  $('#btn-tpl-share').addEventListener('click', () => {
    const t = tplEditing && tplEditing.mode === 'gs1' ? { ...tplEditing, name: $('#tpl-name').value.trim() || tplEditing.name } : readTplForm();
    if (!t.name) { toast('Geef het sjabloon eerst een naam'); return; }
    openTemplateQr(t);
  });

  // ----- Sjabloon delen als QR -----

  const tplQrDialog = $('#tpl-qr');
  let tplQrCode = '';
  let tplQrName = '';

  function openTemplateQr(t) {
    tplQrCode = Decoder.templateToCode(t);
    tplQrName = t.name;
    $('#tpl-qr-title').textContent = 'Sjabloon: ' + t.name;
    renderQrInto($('#tpl-qr-box'), tplQrCode, 'M', 'qr');
    stopCamera();
    if (!tplQrDialog.open) tplQrDialog.showModal();
  }

  $('#btn-tpl-qr-close').addEventListener('click', () => tplQrDialog.close());
  tplQrDialog.addEventListener('close', afterDialogClose);
  $('#btn-tpl-qr-download').addEventListener('click', () => downloadPng(tplQrCode, 'sjabloon ' + tplQrName, 'M', 'qr'));
  $('#btn-tpl-qr-save').addEventListener('click', async () => {
    await DB.add({ content: tplQrCode, kind: 'template', source: 'created', title: 'Sjabloon ' + tplQrName, format: 'qr' });
    toast('Sjabloon-QR opgeslagen in je kluis');
  });

  // ----- Sjabloon importeren uit een gescande code -----

  async function importTemplateCode(content) {
    const t = Decoder.templateFromCode(content);
    if (!t) { toast('Dit is geen geldig sjabloon'); return; }
    const existing = (await DB.templates()).find((x) => x.name === t.name);
    if (existing && !confirm('Er is al een sjabloon "' + t.name + '". Vervangen?')) return;
    await DB.saveTemplate({ ...t, id: existing ? existing.id : undefined });
    await loadTemplates();
    toast('Sjabloon "' + t.name + '" geïmporteerd');
  }

  // ---------- Back-up ----------

  $('#btn-export').addEventListener('click', async () => {
    const items = await DB.all();
    const templates = await DB.templates();
    const blob = new Blob([JSON.stringify({ app: 'qrkluis', version: 2, exportedAt: new Date().toISOString(), items, templates }, null, 2)],
      { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'qrkluis-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const raw = Array.isArray(data) ? data : data.items;
      if (!Array.isArray(raw)) throw new Error('ongeldig');
      const now = Date.now();
      const items = raw.filter((i) => i && typeof i.content === 'string' && i.content).map((i) => ({
        id: typeof i.id === 'string' && i.id ? i.id : (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)),
        title: String(i.title || ''),
        content: i.content,
        notes: String(i.notes || ''),
        kind: QR.detectKind(i.content),
        source: i.source === 'created' ? 'created' : 'scanned',
        favorite: !!i.favorite,
        format: i.format === 'datamatrix' ? 'datamatrix' : 'qr',
        createdAt: Number(i.createdAt) || now,
        updatedAt: Number(i.updatedAt) || now,
      }));
      const n = await DB.importMany(items);
      if (data && Array.isArray(data.templates)) {
        const templates = data.templates.filter((t) => t && typeof t.name === 'string').map((t) => ({
          id: typeof t.id === 'string' && t.id ? t.id : String(Math.random()).slice(2),
          name: t.name,
          mode: t.mode === 'gs1' ? 'gs1' : 'split',
          separator: String(t.separator || ''),
          kv: String(t.kv || ''),
          prefix: String(t.prefix || ''),
          fieldNames: Array.isArray(t.fieldNames) ? t.fieldNames.map(String) : [],
          fieldDefaults: Array.isArray(t.fieldDefaults) ? t.fieldDefaults.map(String) : [],
          separators: Array.isArray(t.separators) ? t.separators.map(String) : [],
          terminator: String(t.terminator || ''),
          updatedAt: Number(t.updatedAt) || now,
        }));
        await DB.importTemplates(templates);
        loadTemplates();
      }
      toast(n + ' QR-code' + (n === 1 ? '' : 's') + ' geïmporteerd');
      renderVault();
    } catch (err) {
      toast('Dit is geen geldige QRkluis-back-up');
    }
  });

  // ---------- Help ----------

  const helpDialog = $('#help');

  function openHelp(topic, scroll) {
    $('#help-search').value = '';
    filterHelp();
    helpDialog.querySelectorAll('details').forEach((d) => { d.open = d.dataset.topic === topic; });
    $('#help-version').textContent = window.QRKLUIS_VERSION || '';
    stopCamera();
    if (!helpDialog.open) helpDialog.showModal();
    const target = topic && document.getElementById('help-' + topic);
    helpDialog.scrollTop = 0;
    if (target && scroll) setTimeout(() => target.scrollIntoView({ block: 'start' }), 0);
  }

  function filterHelp() {
    const q = $('#help-search').value.trim().toLowerCase();
    let shown = 0;
    helpDialog.querySelectorAll('details').forEach((d) => {
      const hit = !q || d.textContent.toLowerCase().includes(q);
      d.hidden = !hit;
      if (q) d.open = hit;
      if (hit) shown++;
    });
    $('#help-none').hidden = shown > 0;
  }

  $('#btn-help').addEventListener('click', () => openHelp(currentTab === 'scan' ? 'start' : currentTab));
  document.querySelectorAll('[data-help]').forEach((b) => b.addEventListener('click', () => openHelp(b.dataset.help, true)));
  $('#help-search').addEventListener('input', filterHelp);
  $('#btn-help-close').addEventListener('click', () => helpDialog.close());
  helpDialog.addEventListener('click', (e) => { if (e.target === helpDialog) helpDialog.close(); });
  helpDialog.addEventListener('close', afterDialogClose);

  // ---------- Start ----------

  $('#app-version').textContent = window.QRKLUIS_VERSION || '';

  Link.init({
    toast,
    onReceive: onReceivedFromPhone,
    onChange: () => {
      if (lastScan && !Link.isPairCode(lastScan)) $('#btn-scan-send').hidden = lastFromPhone || !Link.isPhone();
    },
    scanPairCode: () => { $('#scan-result').hidden = true; showTab('scan'); autoStartCamera(); },
  });
  Link.dialog.addEventListener('close', afterDialogClose);
  $('#btn-link').addEventListener('click', stopCamera);
  $('#link-bar').addEventListener('click', stopCamera);

  renderCreateFields();
  loadTemplates();
  const initial = location.hash.slice(1);
  showTab(['scan', 'vault', 'history', 'create'].includes(initial) ? initial : 'scan');

  if ('serviceWorker' in navigator) {
    // Herlaad één keer zodra een nieuwe versie de pagina overneemt, zodat alle bestanden bij elkaar passen.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }
})();
