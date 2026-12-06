/* DukaanScan UI. Plain JavaScript, no framework, no build step. */
(function () {
  'use strict';

  const { createStore, stockOf, sortedBatches, isLow, todayISO, addDaysISO, round2 } = window.DukaanStore;
  const Code128 = window.Code128;

  // ------------------------------------------------------------------ storage
  let storage;
  try {
    storage = window.localStorage;
    storage.setItem('dukaanscan:probe', '1');
    storage.removeItem('dukaanscan:probe');
  } catch (e) {
    // Private mode etc.: keep working in memory (data is lost on reload).
    const mem = {};
    storage = {
      getItem: (k) => (k in mem ? mem[k] : null),
      setItem: (k, v) => { mem[k] = String(v); },
      removeItem: (k) => { delete mem[k]; },
    };
  }
  const store = createStore(storage);
  const CART_KEY = 'dukaanscan:cart';

  const inNativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const ui = { tab: 'bill', cart: loadCart() };
  let billRefresh = null;

  function loadCart() {
    try {
      const c = JSON.parse(storage.getItem(CART_KEY) || '[]');
      return Array.isArray(c) ? c.filter((l) => l && l.productId && l.qty > 0) : [];
    } catch (e) { return []; }
  }
  const saveCart = () => storage.setItem(CART_KEY, JSON.stringify(ui.cart));

  // ------------------------------------------------------------------ helpers
  const $ = (sel) => document.querySelector(sel);
  const money = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const qtyText = (q, unit) => (+Number(q).toFixed(3)) + ' ' + unit;
  const productById = (id) => store.state.products.find((p) => p.id === id);
  const customerById = (id) => store.state.customers.find((c) => c.id === id);

  function fmtDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  const fmtDateTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  function append(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false) continue;
      el.append(k.nodeType ? k : document.createTextNode(String(k)));
    }
  }
  /** Tiny hyperscript helper. Text is always inserted as text, never as HTML. */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    let value;
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'value') value = v;
        else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    append(el, kids);
    if (value !== undefined) el.value = value; // after children, so <select> works
    return el;
  }
  const numInput = (value, extra) =>
    h('input', Object.assign({ type: 'number', inputmode: 'decimal', step: 'any', min: '0', value: value == null ? '' : value }, extra));
  const field = (label, input, hint) =>
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint && h('span', { class: 'hint' }, hint));
  const errorBox = () => h('p', { class: 'form-error', role: 'alert', hidden: true });
  function showError(box, e) { box.textContent = e.message || String(e); box.hidden = false; }

  // ------------------------------------------------------------------- dialog
  const dlg = $('#dialog');
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  function openDialog(title, ...body) {
    dlg.replaceChildren(
      h('div', { class: 'dlg-head' }, h('h2', null, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
      h('div', { class: 'dlg-body' }, body)
    );
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
  }

  // -------------------------------------------------------------------- toast
  function toast(message, opts) {
    opts = opts || {};
    const el = h('div', { class: 'toast ' + (opts.kind || '') },
      h('span', null, message),
      opts.action && h('button', { class: 'link', type: 'button', onclick: () => { opts.action.run(); el.remove(); } }, opts.action.label),
      opts.sticky && h('button', { class: 'link', type: 'button', onclick: () => el.remove() }, 'Dismiss'));
    $('#toasts').append(el);
    if (!opts.sticky) setTimeout(() => el.remove(), opts.kind === 'error' ? 6000 : 3500);
  }

  function notifyLow(p) {
    const msg = "You're running low on " + p.name + '. We recommend you buy some.';
    toast(msg + ' (' + qtyText(stockOf(p), p.unit) + ' left)', { kind: 'warn', sticky: true });
    if ('Notification' in window && Notification.permission === 'granted') {
      const title = 'Low stock: ' + p.name;
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then((r) => r.showNotification(title, { body: msg })).catch(() => {});
      } else {
        try { new Notification(title, { body: msg }); } catch (e) { /* ignore */ }
      }
    }
  }

  let audioCtx;
  function beep() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.value = 0.05;
      o.connect(g);
      g.connect(audioCtx.destination);
      o.start();
      o.stop(audioCtx.currentTime + 0.08);
      if (navigator.vibrate) navigator.vibrate(30);
    } catch (e) { /* sound is optional */ }
  }

  // ------------------------------------------------------------------ scanner
  const scanner = {
    stream: null, timer: null, detector: null, last: '', lastAt: 0, busy: false,
    supported() {
      return 'BarcodeDetector' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    },
    async start(video, onCode) {
      if (!this.supported()) {
        throw new Error('Camera scanning is not available in this browser. Use Chrome on Android, a USB/Bluetooth scanner, or type the code.');
      }
      const wanted = ['code_128', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_39', 'itf', 'qr_code'];
      let formats = wanted;
      try {
        const sup = await window.BarcodeDetector.getSupportedFormats();
        formats = wanted.filter((f) => sup.includes(f));
      } catch (e) { /* use defaults */ }
      this.detector = new window.BarcodeDetector({ formats });
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      } catch (e) {
        if (e && e.name === 'NotAllowedError') throw new Error('Camera permission was denied. Allow camera access in the browser settings.');
        throw e;
      }
      video.srcObject = this.stream;
      await video.play();
      this.timer = setInterval(async () => {
        if (this.busy || video.readyState < 2) return;
        this.busy = true;
        try {
          const found = await this.detector.detect(video);
          if (found.length) {
            const value = found[0].rawValue;
            const now = Date.now();
            // Ignore the same code while it stays in view, so one item = one scan.
            if (value !== this.last || now - this.lastAt > 1500) onCode(value);
            this.last = value;
            this.lastAt = now;
          }
        } catch (e) { /* frame not ready */ }
        this.busy = false;
      }, 150);
    },
    stop() {
      clearInterval(this.timer);
      this.timer = null;
      if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
    },
  };

  // In the Android app, scanning goes through Google's ML Kit scanner (Capacitor plugin),
  // which is faster and more reliable than the browser's detector.
  const nativeScanner = {
    plugin() {
      const C = window.Capacitor;
      return C && C.isNativePlatform && C.isNativePlatform() && C.Plugins ? C.Plugins.BarcodeScanning || null : null;
    },
    available() { return !!this.plugin(); },
    /** Opens the scanner once. Resolves with the code, or null if the person backed out. */
    async scanOnce() {
      const BS = this.plugin();
      const perm = await BS.requestPermissions();
      if (perm.camera !== 'granted' && perm.camera !== 'limited') throw new Error('Camera permission was denied. Allow it in Android Settings, Apps, DukaanScan.');
      try {
        const mod = await BS.isGoogleBarcodeScannerModuleAvailable();
        if (!mod.available) {
          await BS.installGoogleBarcodeScannerModule();
          throw new Error('Downloading the scanner component from Google. Try again in a minute.');
        }
      } catch (e) {
        if (/Downloading/.test(e.message)) throw e; // other errors: try scanning anyway
      }
      try {
        const res = await BS.scan();
        return res.barcodes && res.barcodes.length ? res.barcodes[0].rawValue : null;
      } catch (e) {
        if (/cancel/i.test(String(e && e.message))) return null;
        throw e;
      }
    },
  };

  // --------------------------------------------------------------------- nav
  const TABS = [
    { id: 'bill', label: 'Bill' },
    { id: 'stock', label: 'Stock' },
    { id: 'udhar', label: 'Udhar' },
    { id: 'more', label: 'More' },
  ];

  function attentionCount() {
    const ids = new Set(store.lowStockProducts().map((p) => p.id));
    store.expiringBatches(3).forEach((x) => ids.add(x.product.id));
    return ids.size;
  }

  function renderNav() {
    const n = attentionCount();
    $('#nav').replaceChildren(
      ...TABS.map((t) =>
        h('button', { type: 'button', 'aria-current': ui.tab === t.id ? 'page' : null, onclick: () => go(t.id) },
          t.label, t.id === 'stock' && n > 0 && h('span', { class: 'badge', 'aria-label': n + ' items need attention' }, n)))
    );
    $('#shop-name').textContent = store.state.settings.shopName || 'DukaanScan';
  }

  function go(tab) { ui.tab = tab; render(); window.scrollTo(0, 0); }

  function render() {
    scanner.stop();
    billRefresh = null;
    const root = $('#view');
    root.replaceChildren();
    ({ bill: viewBill, stock: viewStock, udhar: viewUdhar, more: viewMore })[ui.tab](root);
    renderNav();
  }

  store.subscribe(() => {
    renderNav();
    if (ui.tab === 'bill') { if (billRefresh) billRefresh(); } else render();
  });

  // ------------------------------------------------------------------- billing
  function addToCart(product, qty) {
    qty = qty || 1;
    const line = ui.cart.find((l) => l.productId === product.id);
    if (line) line.qty = DukaanRound(line.qty + qty);
    else ui.cart.push({ productId: product.id, qty });
    saveCart();
    if (billRefresh) billRefresh();
  }
  const DukaanRound = (n) => Math.round(n * 1000) / 1000;

  function viewBill(root) {
    const video = h('video', { class: 'scan-video', playsinline: true, muted: true });
    const camBox = h('div', { class: 'cam', hidden: true }, video, h('span', { class: 'hint' }, 'Point the camera at a barcode. It keeps scanning until you close it.'));
    const camBtn = h('button', { class: 'btn', type: 'button' }, nativeScanner.available() ? 'Scan item' : 'Scan with camera');
    const input = h('input', { type: 'text', placeholder: 'Code or product name', autocomplete: 'off', enterkeyhint: 'go', 'aria-label': 'Barcode or product name' });
    const results = h('div', { class: 'results' });
    const alertBox = h('div');
    const cartBox = h('div');
    const totalEl = h('span', { class: 'big' });
    const countEl = h('span', { class: 'sub' });
    const paidBtn = h('button', { class: 'btn primary', type: 'button' }, 'Confirm as Paid');
    const udharBtn = h('button', { class: 'btn', type: 'button' }, 'Add to Udhar');
    const cancelBtn = h('button', { class: 'btn danger', type: 'button' }, 'Cancel bill');
    const finePointer = window.matchMedia && window.matchMedia('(pointer: fine)').matches;

    function handleCode(code) {
      const p = store.findByCode(code);
      if (p) { addToCart(p); beep(); return true; }
      toast('No product has the barcode ' + code, { kind: 'warn', action: { label: 'Add product', run: () => openAddProduct({ code }) } });
      return false;
    }

    async function toggleCam() {
      if (nativeScanner.available()) {
        try {
          const code = await nativeScanner.scanOnce();
          if (code) handleCode(code);
        } catch (e) { toast(e.message || 'Could not open the scanner', { kind: 'error' }); }
        return;
      }
      if (scanner.stream) { stopCam(); return; }
      try {
        await scanner.start(video, handleCode);
        camBox.hidden = false;
        camBtn.textContent = 'Close camera';
      } catch (e) {
        scanner.stop();
        toast(e.message || 'Could not start the camera', { kind: 'error' });
      }
    }
    function stopCam() { scanner.stop(); camBox.hidden = true; camBtn.textContent = 'Scan with camera'; }
    camBtn.addEventListener('click', toggleCam);

    function drawResults() {
      results.replaceChildren();
      const q = input.value.trim();
      if (!q) return;
      store.search(q).slice(0, 6).forEach((p) =>
        results.append(
          h('button', { class: 'item', type: 'button', onclick: () => { addToCart(p); input.value = ''; drawResults(); if (finePointer) input.focus(); } },
            h('span', { class: 'main' }, h('strong', null, p.name), h('span', { class: 'sub' }, money(p.price) + ' per ' + p.unit)),
            h('span', { class: 'right sub' }, qtyText(stockOf(p), p.unit) + ' in stock'))));
      if (!results.children.length) results.append(h('p', { class: 'hint' }, 'No match. Press Enter to add "' + q + '" as a new product barcode.'));
    }
    input.addEventListener('input', drawResults);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      const exact = store.findByCode(q);
      const matches = store.search(q);
      if (exact) handleCode(q);
      else if (matches.length === 1) addToCart(matches[0]);
      else if (!matches.length) handleCode(q);
      else return; // several name matches: let the person tap one
      input.value = '';
      drawResults();
    });

    function lineNode(l, p) {
      const amount = round2(l.qty * p.price);
      const stock = stockOf(p);
      const qty = numInput(l.qty, { min: '0', 'aria-label': 'Quantity of ' + p.name, class: 'qty' });
      const setQty = (v) => {
        if (!(v > 0)) { removeLine(l); return; }
        l.qty = DukaanRound(v); saveCart(); renderCart();
      };
      qty.addEventListener('change', () => { const v = Number(qty.value); if (qty.value.trim() === '' || !(v > 0)) renderCart(); else setQty(v); });
      return h('div', { class: 'line' },
        h('div', null,
          h('strong', null, p.name),
          h('span', { class: 'sub' }, money(p.price) + ' per ' + p.unit),
          l.qty > stock && h('span', { class: 'chip warn' }, 'Stock shows only ' + qtyText(stock, p.unit))),
        h('div', { class: 'line-amt' }, money(amount)),
        h('div', { class: 'line-actions' },
          h('div', { class: 'line-qty' },
            h('button', { class: 'step', type: 'button', 'aria-label': 'One less ' + p.name, onclick: () => setQty(l.qty - 1) }, '−'),
            qty,
            h('button', { class: 'step', type: 'button', 'aria-label': 'One more ' + p.name, onclick: () => setQty(l.qty + 1) }, '+'),
            h('span', { class: 'sub' }, p.unit)),
          h('button', { class: 'btn quiet', type: 'button', onclick: () => removeLine(l) }, 'Remove')));
    }
    function removeLine(l) { ui.cart = ui.cart.filter((x) => x !== l); saveCart(); renderCart(); }

    function renderCart() {
      const lines = ui.cart.map((l) => ({ l, p: productById(l.productId) })).filter((x) => x.p);
      ui.cart = lines.map((x) => x.l);
      cartBox.replaceChildren();
      if (!lines.length) cartBox.append(h('p', { class: 'empty' }, 'No items yet. Scan a barcode or search by name above.'));
      let total = 0;
      lines.forEach(({ l, p }) => { total += round2(l.qty * p.price); cartBox.append(lineNode(l, p)); });
      totalEl.textContent = money(round2(total));
      countEl.textContent = lines.length + (lines.length === 1 ? ' item' : ' items');
      [paidBtn, udharBtn, cancelBtn].forEach((b) => { b.disabled = !lines.length; });
    }

    function renderAlert() {
      alertBox.replaceChildren();
      const n = attentionCount();
      if (n) alertBox.append(h('div', { class: 'card warn' }, h('div', { class: 'attn' }, h('span', null, n + (n === 1 ? ' item needs' : ' items need') + ' attention (low stock or expiring)'), h('button', { class: 'link', type: 'button', onclick: () => go('stock') }, 'View'))));
    }

    billRefresh = () => { renderCart(); renderAlert(); };

    paidBtn.addEventListener('click', () => { if (finishBill('paid')) renderCart(); });
    udharBtn.addEventListener('click', askUdhar);
    cancelBtn.addEventListener('click', () => {
      if (!ui.cart.length) return;
      if (confirm('Discard this bill? Nothing will be taken out of stock.')) { ui.cart = []; saveCart(); renderCart(); }
    });

    root.append(
      alertBox,
      h('div', { class: 'scan-row' }, input, camBtn),
      camBox, results,
      h('div', { class: 'card' },
        cartBox,
        h('div', { class: 'totalbar' }, h('span', null, h('strong', null, 'Total'), ' ', countEl), totalEl),
        h('div', { class: 'pay-actions' }, paidBtn, udharBtn, cancelBtn)));
    billRefresh();
    if (finePointer) input.focus();
  }

  /** Completes the current bill. Returns true when it went through. */
  function finishBill(mode, extra) {
    const short = ui.cart
      .map((l) => ({ l, p: productById(l.productId) }))
      .filter((x) => x.p && x.l.qty > stockOf(x.p));
    let allowOversell = false;
    if (short.length) {
      const names = short.map((x) => x.p.name + ' (' + qtyText(stockOf(x.p), x.p.unit) + ' in stock)').join(', ');
      if (!confirm('Your stock count is lower than this bill for: ' + names + '.\n\nSell anyway? Stock for these will go to 0.')) return false;
      allowOversell = true;
    }
    try {
      const { sale, lowStock } = store.checkout(Object.assign({ items: ui.cart.map((l) => ({ productId: l.productId, qty: l.qty })), mode }, extra), { allowOversell });
      ui.cart = [];
      saveCart();
      const who = sale.customerId && customerById(sale.customerId) ? ' to ' + customerById(sale.customerId).name : '';
      toast(mode === 'paid' ? 'Paid ' + money(sale.total) + '. Stock updated.' : money(sale.total) + ' added to Udhar' + who + '. Stock updated.');
      lowStock.forEach(notifyLow);
      return true;
    } catch (e) {
      toast(e.message, { kind: 'error' });
      return false;
    }
  }

  function askUdhar() {
    if (!ui.cart.length) return;
    const total = store.priceBill(ui.cart.map((l) => ({ productId: l.productId, qty: l.qty }))).total;
    const err = errorBox();
    const customers = store.state.customers.slice().sort((a, b) => a.name.localeCompare(b.name));
    const pick = h('select', null,
      h('option', { value: '' }, 'New person'),
      customers.map((c) => h('option', { value: c.id }, c.name + (c.balance > 0 ? ' (owes ' + money(c.balance) + ')' : ''))));
    const name = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Name' });
    const phone = h('input', { type: 'tel', autocomplete: 'off', placeholder: 'Optional' });
    const address = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Optional' });
    const newFields = h('div', null, field('Name', name), field('Phone', phone), field('Address', address));
    pick.addEventListener('change', () => { newFields.hidden = !!pick.value; });
    pick.hidden = !customers.length;
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        err.hidden = true;
        if (!pick.value && !name.value.trim()) { showError(err, new Error('Name is required')); return; }
        const extra = pick.value ? { customerId: pick.value } : { newCustomer: { name: name.value, phone: phone.value, address: address.value } };
        dlg.close();
        if (finishBill('udhar', extra) && billRefresh) billRefresh();
      },
    },
      h('p', null, 'Add ', h('strong', null, money(total)), ' to Udhar for:'),
      customers.length ? field('Person', pick) : null,
      newFields, err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Back'), h('button', { class: 'btn primary', type: 'submit' }, 'Add to Udhar')));
    openDialog('Add to Udhar', form);
    if (!customers.length) name.focus();
  }

  // --------------------------------------------------------------------- stock
  function stockChip(p) {
    const s = stockOf(p);
    if (s <= 0) return h('span', { class: 'chip danger' }, 'Out of stock');
    if (isLow(p)) return h('span', { class: 'chip warn' }, 'Running low');
    return null;
  }

  function viewStock(root) {
    const list = h('div', { class: 'list' });
    const search = h('input', { type: 'search', placeholder: 'Search products', 'aria-label': 'Search products' });

    function drawList() {
      list.replaceChildren();
      const items = store.search(search.value).sort((a, b) => a.name.localeCompare(b.name));
      if (!store.state.products.length) {
        list.append(h('div', { class: 'empty' }, h('p', null, 'No products yet. Add your first product, then print its barcode.')));
        return;
      }
      if (!items.length) list.append(h('p', { class: 'empty' }, 'No product matches "' + search.value.trim() + '".'));
      items.forEach((p) =>
        list.append(h('button', { class: 'item', type: 'button', onclick: () => openProduct(p.id) },
          h('span', { class: 'main' }, h('strong', null, p.name), h('span', { class: 'sub' }, money(p.price) + ' per ' + p.unit + ' · code ' + p.code)),
          h('span', { class: 'right' }, h('span', { class: 'num' }, qtyText(stockOf(p), p.unit)), h('span', { class: 'sub' }, stockChip(p))))));
    }
    search.addEventListener('input', drawList);

    root.append(
      h('div', { class: 'toolbar' }, h('h1', null, 'Stock'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', disabled: !store.state.products.length, onclick: () => openLabels() }, 'Print labels'),
          h('button', { class: 'btn primary', type: 'button', onclick: () => openAddProduct() }, 'Add product'))),
      attentionCard(), search, h('div', { style: 'height:10px' }), list);
    drawList();
  }

  function attentionCard() {
    const low = store.lowStockProducts();
    const exp = store.expiringBatches(3);
    if (!low.length && !exp.length) return null;
    const today = todayISO();
    return h('div', { class: 'card warn' },
      h('strong', null, 'Needs attention'),
      low.slice(0, 8).map((p) =>
        h('div', { class: 'attn' },
          h('span', null, "You're running low on " + p.name + ': ' + qtyText(stockOf(p), p.unit) + ' left. We recommend you buy some.'),
          h('button', { class: 'btn', type: 'button', onclick: () => openProduct(p.id) }, 'Add stock'))),
      exp.slice(0, 8).map((x) =>
        h('div', { class: 'attn' },
          h('span', null, x.product.name + ': ' + qtyText(x.batch.qty, x.product.unit) + (x.batch.expiry < today ? ' expired on ' : x.batch.expiry === today ? ' expires today' : ' expires on ') + (x.batch.expiry === today ? '' : fmtDate(x.batch.expiry))),
          h('button', { class: 'btn', type: 'button', onclick: () => openProduct(x.product.id) }, 'Open'))));
  }

  function openAddProduct(prefill) {
    prefill = prefill || {};
    const err = errorBox();
    const name = h('input', { type: 'text', autocomplete: 'off', placeholder: 'e.g. Tomato', value: prefill.name || '' });
    const unit = h('input', { type: 'text', list: 'units', value: 'pc', autocomplete: 'off' });
    const price = numInput('', { placeholder: '0' });
    const qty = numInput('', { placeholder: '0' });
    const expiry = h('input', { type: 'date' });
    const batchLabel = h('input', { type: 'text', autocomplete: 'off', placeholder: 'e.g. Invoice 4471 or supplier name' });
    const low = numInput('', { placeholder: '0' });
    const code = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Leave blank to generate one', value: prefill.code || '' });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        err.hidden = true;
        try {
          const p = store.addProduct({ name: name.value, unit: unit.value, price: price.value, qty: qty.value, expiry: expiry.value, batchLabel: batchLabel.value, lowStockAt: low.value, code: code.value });
          openProduct(p.id, 'Saved. Print this barcode and stick it on the item.');
        } catch (x) { showError(err, x); }
      },
    },
      field('Product name', name),
      h('div', { class: 'grid2' }, field('Unit', unit, 'kg, pc, litre...'), field('Price per unit (₹)', price)),
      h('div', { class: 'grid2' }, field('Stock you have now', qty), field('Batch expiry date', expiry, 'Optional. One date for the whole lot.')),
      field('Batch note', batchLabel, 'Optional. Helps you tell bulk purchases apart.'),
      field('Remind me to restock at', low, 'You will get a reminder when stock falls to this number or below.'),
      field('Barcode', code, 'One barcode per product, whatever the expiry. Already have a packet barcode? Scan or type it here.'),
      err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save product')));
    openDialog('Add product', form);
    name.focus();
  }

  function barcodeNode(p, height) {
    const box = h('div', { class: 'barcode' });
    box.innerHTML = Code128.toSvg(p.code, { height: height || 50 }); // generated, text is XML-escaped
    return box;
  }

  function openProduct(id, flash) {
    const p = productById(id);
    if (!p) { dlg.close(); return; }
    const err = errorBox();
    const name = h('input', { type: 'text', value: p.name });
    const unit = h('input', { type: 'text', list: 'units', value: p.unit });
    const price = numInput(p.price);
    const low = numInput(p.lowStockAt);
    const saveForm = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        try { store.updateProduct(p.id, { name: name.value, unit: unit.value, price: price.value, lowStockAt: low.value }); openProduct(p.id, 'Changes saved.'); }
        catch (x) { showError(err, x); }
      },
    },
      field('Product name', name),
      h('div', { class: 'grid2' }, field('Unit', unit), field('Price per unit (₹)', price)),
      field('Remind me to restock at', low, 'Reminder appears when stock is this much or less.'),
      h('button', { class: 'btn', type: 'submit' }, 'Save changes'));

    const batches = sortedBatches(p);
    const today = todayISO();
    const batchRows = batches.length
      ? batches.map((b) => {
          const q = numInput(b.qty, { 'aria-label': 'Quantity in this batch' });
          const expired = b.expiry && b.expiry < today;
          const soon = b.expiry && !expired && b.expiry <= addDaysISO(today, 3);
          return h('div', { class: 'batch' },
            h('span', null, b.expiry ? 'Expires ' + fmtDate(b.expiry) : 'No expiry date', b.label ? ' · ' + b.label : '', ' ', expired ? h('span', { class: 'chip danger' }, 'Expired') : soon ? h('span', { class: 'chip warn' }, 'Soon') : null),
            q,
            h('button', { class: 'btn', type: 'button', onclick: () => { try { store.setBatchQty(p.id, b.id, q.value); openProduct(p.id, 'Count updated.'); } catch (x) { showError(err, x); } } }, 'Update'),
            h('button', { class: 'btn danger', type: 'button', onclick: () => { try { store.setBatchQty(p.id, b.id, 0); openProduct(p.id, 'Batch removed.'); } catch (x) { showError(err, x); } } }, 'Remove'));
        })
      : [h('p', { class: 'hint' }, 'No stock yet.')];

    const addQty = numInput('', { placeholder: 'Quantity', 'aria-label': 'Quantity received' });
    const addExp = h('input', { type: 'date', 'aria-label': 'Batch expiry date' });
    const addLabel = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Batch note (optional), e.g. Invoice 4471', 'aria-label': 'Batch note' });
    const addForm = h('form', {
      class: 'grid2',
      onsubmit: (e) => {
        e.preventDefault();
        try { store.addStock(p.id, addQty.value, addExp.value, addLabel.value); openProduct(p.id, 'Batch added.'); } catch (x) { showError(err, x); }
      },
    }, addQty, addExp, h('div', { style: 'grid-column:1/-1' }, addLabel),
      h('button', { class: 'btn primary', type: 'submit', style: 'grid-column:1/-1' }, 'Add batch'));

    openDialog(p.name,
      flash && h('p', { class: 'flash', role: 'status' }, flash),
      err,
      barcodeNode(p),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => openLabels(p.id) }, 'Print barcode label'),
        h('span', { class: 'sub' }, 'Barcode ' + p.code + ' · same for every expiry date')),
      h('h3', null, 'IN STOCK: ' + qtyText(stockOf(p), p.unit).toUpperCase()),
      batchRows,
      h('h3', null, 'ADD A BATCH (BULK PURCHASE, ONE EXPIRY DATE FOR ALL)'), addForm,
      h('h3', null, 'DETAILS'), saveForm,
      h('div', { class: 'row end', style: 'margin-top:18px' },
        h('button', { class: 'btn danger', type: 'button', onclick: () => { if (confirm('Delete ' + p.name + '? Printed labels for it will stop working.')) { store.deleteProduct(p.id); dlg.close(); } } }, 'Delete product')));
  }

  // -------------------------------------------------------------------- labels
  function openLabels(onlyId) {
    const products = store.state.products.slice().sort((a, b) => a.name.localeCompare(b.name));
    const rows = products.map((p) => ({
      p,
      check: h('input', { type: 'checkbox', checked: onlyId ? p.id === onlyId : true, 'aria-label': 'Print ' + p.name }),
      copies: numInput(1, { min: '1', step: '1', inputmode: 'numeric', 'aria-label': 'Copies of ' + p.name, style: 'width:76px' }),
    }));
    const showPrice = h('input', { type: 'checkbox' });
    const err = errorBox();
    const printBtn = h('button', { class: 'btn primary', type: 'button' }, 'Print');
    printBtn.addEventListener('click', () => {
      const chosen = rows.filter((r) => r.check.checked).map((r) => ({ p: r.p, copies: Math.max(1, Math.floor(Number(r.copies.value) || 1)) }));
      if (!chosen.length) { showError(err, new Error('Tick at least one product')); return; }
      if (chosen.reduce((a, c) => a + c.copies, 0) > 500) { showError(err, new Error('Print at most 500 labels at a time')); return; }
      printLabels(chosen, showPrice.checked);
    });
    openDialog('Print barcode labels',
      h('p', { class: 'hint' }, 'Each product has one barcode, so print as many copies as items you want to label.'),
      h('div', { class: 'list' }, rows.map((r) =>
        h('label', { class: 'item', style: 'cursor:default' },
          h('span', { class: 'row' }, r.check, h('span', { class: 'main' }, h('strong', null, r.p.name), h('span', { class: 'sub' }, 'code ' + r.p.code))),
          h('span', { class: 'row' }, h('span', { class: 'sub' }, 'Copies'), r.copies)))),
      h('label', { class: 'row', style: 'margin:14px 0' }, showPrice, h('span', null, 'Show price on label')),
      h('p', { class: 'hint' }, 'Prices change but a printed barcode does not, so leave this off unless you re-print when prices change.'),
      err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), printBtn));
  }

  function labelsHtml(chosen, withPrice) {
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let body = '';
    chosen.forEach(({ p, copies }) => {
      for (let i = 0; i < copies; i++) {
        body += '<div class="label"><div class="label-name">' + esc(p.name + (withPrice ? ' · ' + money(p.price) + '/' + p.unit : '')) + '</div>' + Code128.toSvg(p.code, { height: 50 }) + '</div>';
      }
    });
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Barcode labels</title><style>' +
      '@page{margin:8mm}body{margin:0;font-family:sans-serif}.sheet{display:grid;grid-template-columns:repeat(auto-fill,50mm);gap:2mm}' +
      '.label{width:50mm;padding:1.5mm;border:.2mm dashed #888;break-inside:avoid;text-align:center}' +
      '.label-name{font:600 9pt/1.2 sans-serif;margin-bottom:1mm}.label svg{width:100%;height:auto;display:block}' +
      '</style></head><body><div class="sheet">' + body + '</div></body></html>';
  }

  /** Android WebView cannot print, so in the app we save the labels as a file and open the share sheet. */
  async function shareLabels(chosen, withPrice) {
    const P = window.Capacitor.Plugins;
    const file = await P.Filesystem.writeFile({ path: 'dukaanscan-labels.html', data: labelsHtml(chosen, withPrice), directory: 'CACHE', encoding: 'utf8' });
    await P.Share.share({ title: 'Barcode labels', text: 'Open this file in Chrome and choose Print.', url: file.uri, dialogTitle: 'Send labels to a printer or open them in Chrome' });
  }

  function printLabels(chosen, withPrice) {
    if (inNativeApp && window.Capacitor.Plugins.Filesystem && window.Capacitor.Plugins.Share) {
      dlg.close();
      shareLabels(chosen, withPrice).catch((e) => {
        if (!/cancel/i.test(String(e && e.message))) toast('Could not share the labels: ' + (e.message || e), { kind: 'error' });
      });
      return;
    }
    const area = $('#print-area');
    area.replaceChildren();
    chosen.forEach(({ p, copies }) => {
      for (let i = 0; i < copies; i++) {
        const svg = h('div');
        svg.innerHTML = Code128.toSvg(p.code, { height: 50 });
        area.append(h('div', { class: 'label' }, h('div', { class: 'label-name' }, p.name + (withPrice ? ' · ' + money(p.price) + '/' + p.unit : '')), svg));
      }
    });
    dlg.close();
    setTimeout(() => window.print(), 80);
  }
  window.addEventListener('afterprint', () => $('#print-area').replaceChildren());

  // --------------------------------------------------------------------- udhar
  function viewUdhar(root) {
    const people = store.state.customers.slice().sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
    root.append(
      h('div', { class: 'toolbar' }, h('h1', null, 'Udhar'), h('button', { class: 'btn primary', type: 'button', onclick: openAddCustomer }, 'Add person')),
      h('div', { class: 'card' }, h('span', { class: 'sub' }, 'Total people owe you'), h('div', { class: 'big' }, money(store.totalUdhar()))),
      people.length
        ? h('div', { class: 'list' }, people.map((c) =>
            h('button', { class: 'item', type: 'button', onclick: () => openCustomer(c.id) },
              h('span', { class: 'main' }, h('strong', null, c.name), h('span', { class: 'sub' }, c.phone || c.address || 'No phone or address')),
              h('span', { class: 'right' }, c.balance > 0 ? h('span', { class: 'num' }, money(c.balance)) : h('span', { class: 'chip' }, 'Settled')))))
        : h('p', { class: 'empty' }, 'Nobody owes you anything yet. When a customer buys on credit, tap "Add to Udhar" on the bill.'));
  }

  function openAddCustomer() {
    const err = errorBox();
    const name = h('input', { type: 'text', autocomplete: 'off' });
    const amount = numInput('', { placeholder: '0' });
    const phone = h('input', { type: 'tel', autocomplete: 'off' });
    const address = h('input', { type: 'text', autocomplete: 'off' });
    const note = h('input', { type: 'text', autocomplete: 'off', placeholder: 'e.g. 2 kg rice, 1 oil' });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        try { const c = store.addCustomer({ name: name.value, amount: amount.value, phone: phone.value, address: address.value, note: note.value }); openCustomer(c.id, 'Saved.'); }
        catch (x) { showError(err, x); }
      },
    },
      h('div', { class: 'grid2' }, field('Name', name), field('Amount owed (₹)', amount)),
      field('Phone', phone, 'Optional'), field('Address', address, 'Optional'), field('What they bought', note, 'Optional'),
      err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save')));
    openDialog('Add person', form);
    name.focus();
  }

  function openCustomer(id, flash) {
    const c = customerById(id);
    if (!c) { dlg.close(); return; }
    const entries = c.ledger.slice().reverse().map((l) => {
      const detail = l.type === 'purchase'
        ? l.items.map((i) => i.name + ' ' + qtyText(i.qty, i.unit)).join(', ')
        : l.note || (l.type === 'payment' ? 'Payment received' : 'Added by hand');
      return h('div', { class: 'ledger-entry' },
        h('div', null, h('strong', null, l.type === 'payment' ? 'Payment' : l.type === 'purchase' ? 'Bill' : 'Udhar'), h('span', { class: 'sub' }, fmtDateTime(l.at)), h('span', null, detail),
          l.type === 'purchase' && l.note ? h('span', { class: 'sub' }, l.note) : null),
        h('span', { class: 'num ' + (l.type === 'payment' ? 'minus' : 'plus') }, (l.type === 'payment' ? '−' : '+') + money(l.amount)));
    });
    openDialog(c.name,
      flash && h('p', { class: 'flash', role: 'status' }, flash),
      h('div', { class: 'card' },
        h('span', { class: 'sub' }, c.balance > 0 ? 'Owes you' : 'Nothing owed'),
        h('div', { class: 'big' }, money(c.balance)),
        c.phone && h('p', null, h('a', { href: 'tel:' + c.phone.replace(/[^\d+]/g, '') }, c.phone)),
        c.address && h('p', { class: 'sub' }, c.address)),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', disabled: c.balance <= 0, onclick: () => openMoneyForm(c.id, 'payment') }, 'Record payment'),
        h('button', { class: 'btn', type: 'button', onclick: () => openMoneyForm(c.id, 'udhar') }, 'Add udhar'),
        h('button', { class: 'btn', type: 'button', onclick: () => openCustomerEdit(c.id) }, 'Edit details')),
      h('h3', null, 'HISTORY'),
      entries.length ? entries : h('p', { class: 'hint' }, 'Nothing yet.'),
      h('div', { class: 'row end', style: 'margin-top:18px' },
        h('button', { class: 'btn danger', type: 'button', onclick: () => {
          const warn = c.balance > 0 ? c.name + ' still owes ' + money(c.balance) + '. Delete this profile and its history anyway?' : 'Delete ' + c.name + ' and their history?';
          if (confirm(warn)) { store.deleteCustomer(c.id); dlg.close(); }
        } }, 'Delete person')));
  }

  function openMoneyForm(id, kind) {
    const c = customerById(id);
    const err = errorBox();
    const amount = numInput('', { placeholder: '0' });
    const note = h('input', { type: 'text', autocomplete: 'off', placeholder: kind === 'payment' ? 'e.g. cash, UPI' : 'e.g. what they took' });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        try {
          if (kind === 'payment') store.recordPayment(id, amount.value, note.value); else store.addUdhar(id, amount.value, note.value);
          openCustomer(id, kind === 'payment' ? 'Payment recorded.' : 'Udhar added.');
        } catch (x) { showError(err, x); }
      },
    },
      kind === 'payment' && h('p', { class: 'hint' }, c.name + ' owes ' + money(c.balance) + '.'),
      field('Amount (₹)', amount), field('Note', note, 'Optional'), err,
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => openCustomer(id) }, 'Back'), h('button', { class: 'btn primary', type: 'submit' }, kind === 'payment' ? 'Record payment' : 'Add udhar')));
    openDialog(kind === 'payment' ? 'Record payment' : 'Add udhar', form);
    amount.focus();
  }

  function openCustomerEdit(id) {
    const c = customerById(id);
    const err = errorBox();
    const name = h('input', { type: 'text', value: c.name });
    const phone = h('input', { type: 'tel', value: c.phone });
    const address = h('input', { type: 'text', value: c.address });
    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        try { store.updateCustomer(id, { name: name.value, phone: phone.value, address: address.value }); openCustomer(id, 'Saved.'); } catch (x) { showError(err, x); }
      },
    }, field('Name', name), field('Phone', phone, 'Optional'), field('Address', address, 'Optional'), err,
    h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => openCustomer(id) }, 'Back'), h('button', { class: 'btn primary', type: 'submit' }, 'Save')));
    openDialog('Edit details', form);
  }

  // ---------------------------------------------------------------------- more
  function viewMore(root) {
    const shop = h('input', { type: 'text', value: store.state.settings.shopName, 'aria-label': 'Shop name' });
    shop.addEventListener('change', () => { store.setShopName(shop.value); });
    const sum = store.salesSummary();
    const recent = store.state.sales.slice(-10).reverse();
    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (!confirm('Replace all current data with this backup?')) return;
        try { store.importJSON(String(reader.result)); ui.cart = []; saveCart(); toast('Backup restored.'); render(); } catch (e) { toast(e.message, { kind: 'error' }); }
      };
      reader.readAsText(f);
    });
    const notifSupported = 'Notification' in window;

    root.append(
      h('h1', { style: 'margin-bottom:12px' }, 'More'),
      h('div', { class: 'card' }, h('strong', null, 'Today'),
        h('div', { class: 'grid2', style: 'margin-top:8px' },
          h('div', null, h('span', { class: 'sub' }, 'Received'), h('div', { class: 'big' }, money(sum.paid))),
          h('div', null, h('span', { class: 'sub' }, 'Given on udhar'), h('div', { class: 'big' }, money(sum.udhar)))),
        h('span', { class: 'sub' }, sum.count + (sum.count === 1 ? ' bill' : ' bills') + ' today')),
      h('div', { class: 'card' }, field('Shop name', shop, 'Shown at the top of the app.')),
      h('h3', null, 'RECENT BILLS'),
      recent.length
        ? h('div', { class: 'list' }, recent.map((s) => {
            const cust = s.customerId && customerById(s.customerId);
            return h('div', { class: 'item', style: 'cursor:default' },
              h('span', { class: 'main' }, h('strong', null, s.lines.map((l) => l.name + ' ' + qtyText(l.qty, l.unit)).join(', ')), h('span', { class: 'sub' }, fmtDateTime(s.at) + (s.status === 'udhar' ? ' · Udhar' + (cust ? ' (' + cust.name + ')' : '') : ' · Paid'))),
              h('span', { class: 'num right' }, money(s.total)));
          }))
        : h('p', { class: 'empty' }, 'No bills yet.'),
      h('h3', null, 'DATA'),
      h('div', { class: 'card' },
        h('p', { class: 'hint' }, 'Your data lives only on this phone. Download a backup regularly.'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: downloadBackup }, 'Download backup'),
          h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, 'Restore backup'),
          fileInput,
          notifSupported && Notification.permission !== 'granted' && h('button', { class: 'btn', type: 'button', onclick: askNotifications }, 'Turn on restock notifications'),
          !store.state.products.length && h('button', { class: 'btn', type: 'button', onclick: loadSample }, 'Load sample data'))),
      h('p', { class: 'hint', style: 'text-align:center;margin-top:18px' }, 'DukaanScan · open source (MIT)'));
  }

  function downloadBackup() {
    const blob = new Blob([store.exportJSON()], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'dukaanscan-backup-' + todayISO() + '.json' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function askNotifications() {
    Notification.requestPermission().then((r) => { toast(r === 'granted' ? 'Notifications are on.' : 'Notifications are blocked in the browser.'); render(); });
  }

  function loadSample() {
    const t = todayISO();
    store.addProduct({ name: 'Tomato', unit: 'kg', price: 40, qty: 20, expiry: addDaysISO(t, 4), lowStockAt: 5 });
    store.addProduct({ name: 'Onion', unit: 'kg', price: 30, qty: 50, expiry: addDaysISO(t, 25), lowStockAt: 10 });
    store.addProduct({ name: 'Milk 500 ml', unit: 'pc', price: 28, qty: 12, expiry: addDaysISO(t, 2), lowStockAt: 6 });
    store.addProduct({ name: 'Biscuits', unit: 'packet', price: 10, qty: 60, expiry: addDaysISO(t, 90), lowStockAt: 12 });
    store.addProduct({ name: 'Rice', unit: 'kg', price: 62, qty: 40, lowStockAt: 10 });
    store.addCustomer({ name: 'Ramesh Kumar', amount: 340, phone: '', note: 'Monthly ration' });
    toast('Sample data loaded.');
  }

  // --------------------------------------------------------------------- start
  if (!inNativeApp &&'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode is optional */ });
  }
  render();
})();
