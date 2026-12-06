/*
 * DukaanScan core logic: products, stock batches, billing, Udhar (credit) ledger.
 * Pure JS, no DOM, no dependencies. Works in the browser and in Node (for tests).
 *
 * Money is in rupees, rounded to 2 decimals. Quantities are rounded to 3 decimals
 * so that things sold by weight (0.25 kg) work.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DukaanStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const roundQty = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
  const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

  let idCounter = 0;
  function uid(prefix) {
    idCounter += 1;
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + idCounter.toString(36);
  }

  function todayISO(now) {
    const d = now ? new Date(now) : new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function addDaysISO(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d + days);
    return todayISO(dt);
  }

  function emptyState() {
    return {
      version: 1,
      nextCode: 100001,
      settings: { shopName: 'My Shop' },
      products: [],
      customers: [],
      sales: [],
    };
  }

  function stockOf(product) {
    return roundQty(product.batches.reduce((a, b) => a + b.qty, 0));
  }

  function sortedBatches(product) {
    // Earliest expiry first; batches without expiry go last; ties by date added.
    return product.batches
      .slice()
      .sort((a, b) => {
        if (a.expiry && b.expiry && a.expiry !== b.expiry) return a.expiry < b.expiry ? -1 : 1;
        if (a.expiry && !b.expiry) return -1;
        if (!a.expiry && b.expiry) return 1;
        return a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : 0;
      });
  }

  function isLow(product) {
    return stockOf(product) <= product.lowStockAt;
  }

  /**
   * @param storage  object with getItem/setItem (localStorage or a test double)
   * @param key      storage key
   */
  function createStore(storage, key) {
    key = key || 'dukaanscan:v1';
    const listeners = new Set();
    let state = load();

    function load() {
      try {
        const raw = storage && storage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          return Object.assign(emptyState(), parsed);
        }
      } catch (e) {
        /* corrupted data: start fresh rather than crash the shop */
      }
      return emptyState();
    }

    function commit(next) {
      state = next;
      if (storage) storage.setItem(key, JSON.stringify(state));
      listeners.forEach((fn) => fn(state));
    }

    const clone = () => JSON.parse(JSON.stringify(state));

    function requireProduct(s, id) {
      const p = s.products.find((x) => x.id === id);
      if (!p) throw new Error('Product not found');
      return p;
    }
    function requireCustomer(s, id) {
      const c = s.customers.find((x) => x.id === id);
      if (!c) throw new Error('Customer not found');
      return c;
    }

    function cleanText(v) {
      const t = (v == null ? '' : String(v)).trim();
      return t || '';
    }

    function validateExpiry(expiry) {
      if (expiry == null || expiry === '') return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw new Error('Expiry date must look like YYYY-MM-DD');
      return expiry;
    }

    function validatePrice(value) {
      if (value == null || String(value).trim() === '') throw new Error('Price is required');
      const price = Number(value);
      if (!isNum(price) || price < 0) throw new Error('Price must be a number, 0 or more');
      return round2(price);
    }

    function validateQty(qty, label) {
      qty = Number(qty);
      if (!isNum(qty) || qty < 0) throw new Error((label || 'Quantity') + ' must be a number, 0 or more');
      return roundQty(qty);
    }

    // ---------------------------------------------------------------- products
    function addProduct(input) {
      const s = clone();
      const name = cleanText(input.name);
      if (!name) throw new Error('Product name is required');
      const price = validatePrice(input.price);
      const lowStockAt = input.lowStockAt === '' || input.lowStockAt == null ? 0 : validateQty(input.lowStockAt, 'Low-stock level');

      let code = cleanText(input.code);
      if (code) {
        if (s.products.some((p) => p.code === code)) throw new Error('Another product already uses barcode ' + code);
      } else {
        while (s.products.some((p) => p.code === String(s.nextCode))) s.nextCode += 1;
        code = String(s.nextCode);
        s.nextCode += 1;
      }

      const product = {
        id: uid('p_'),
        code,
        name,
        unit: cleanText(input.unit) || 'pc',
        price,
        lowStockAt,
        batches: [],
        createdAt: new Date().toISOString(),
      };
      const qty = input.qty === '' || input.qty == null ? 0 : validateQty(input.qty, 'Stock');
      if (qty > 0) {
        product.batches.push({ id: uid('b_'), qty, expiry: validateExpiry(input.expiry), label: cleanText(input.batchLabel), addedAt: product.createdAt });
      }
      s.products.push(product);
      commit(s);
      return product;
    }

    /** Edit name/unit/price/low-stock level. The barcode itself never changes (labels are already stuck on items). */
    function updateProduct(id, patch) {
      const s = clone();
      const p = requireProduct(s, id);
      if ('name' in patch) {
        const name = cleanText(patch.name);
        if (!name) throw new Error('Product name is required');
        p.name = name;
      }
      if ('unit' in patch) p.unit = cleanText(patch.unit) || 'pc';
      if ('price' in patch) p.price = validatePrice(patch.price);
      if ('lowStockAt' in patch) {
        p.lowStockAt = patch.lowStockAt === '' || patch.lowStockAt == null ? 0 : validateQty(patch.lowStockAt, 'Low-stock level');
      }
      commit(s);
      return p;
    }

    function deleteProduct(id) {
      const s = clone();
      requireProduct(s, id);
      s.products = s.products.filter((p) => p.id !== id);
      commit(s);
    }

    /** Receive new stock, optionally with an expiry date. Same expiry merges into one batch. */
    function addStock(productId, qty, expiry, label) {
      const s = clone();
      const p = requireProduct(s, productId);
      qty = validateQty(qty);
      if (qty <= 0) throw new Error('Enter a quantity greater than 0');
      expiry = validateExpiry(expiry);
      label = cleanText(label);
      // A bulk purchase with one expiry date is one batch. Buying the same expiry again
      // under the same note tops up that batch instead of creating a duplicate.
      const existing = p.batches.find((b) => (b.expiry || null) === expiry && (b.label || '') === label);
      if (existing) existing.qty = roundQty(existing.qty + qty);
      else p.batches.push({ id: uid('b_'), qty, expiry, label, addedAt: new Date().toISOString() });
      commit(s);
      return p;
    }

    /** Correct a batch count (damage, spoilage, recount). Setting 0 removes the batch. */
    function setBatchQty(productId, batchId, qty) {
      const s = clone();
      const p = requireProduct(s, productId);
      qty = validateQty(qty);
      const b = p.batches.find((x) => x.id === batchId);
      if (!b) throw new Error('Batch not found');
      if (qty === 0) p.batches = p.batches.filter((x) => x.id !== batchId);
      else b.qty = qty;
      commit(s);
      return p;
    }

    const findByCode = (code) => state.products.find((p) => p.code === cleanText(code)) || null;

    function search(text) {
      const q = cleanText(text).toLowerCase();
      if (!q) return state.products.slice();
      return state.products.filter((p) => p.name.toLowerCase().includes(q) || p.code.includes(q));
    }

    const lowStockProducts = () => state.products.filter(isLow);

    /** Batches that are expired or expire within `days` days (and still have stock). */
    function expiringBatches(days, now) {
      const today = todayISO(now);
      const limit = addDaysISO(today, days == null ? 3 : days);
      const out = [];
      state.products.forEach((p) =>
        p.batches.forEach((b) => {
          if (b.qty > 0 && b.expiry && b.expiry <= limit) {
            out.push({ product: p, batch: b, expired: b.expiry < today });
          }
        })
      );
      return out.sort((a, b) => (a.batch.expiry < b.batch.expiry ? -1 : 1));
    }

    // ----------------------------------------------------------------- billing
    function priceBill(items) {
      const lines = [];
      let total = 0;
      for (const it of items) {
        const p = state.products.find((x) => x.id === it.productId);
        if (!p) throw new Error('A product on this bill no longer exists');
        const qty = roundQty(it.qty);
        if (!isNum(qty) || qty <= 0) throw new Error('Quantity for ' + p.name + ' must be more than 0');
        const amount = round2(qty * p.price);
        total += amount;
        lines.push({ productId: p.id, name: p.name, unit: p.unit, qty, price: p.price, amount });
      }
      return { lines, total: round2(total) };
    }

    /**
     * Finish a bill. This is the only place stock is deducted.
     * Cancelling a bill simply means never calling checkout().
     *
     * @param {{items: {productId:string, qty:number}[], mode: 'paid'|'udhar',
     *          customerId?: string, newCustomer?: {name, phone?, address?}}} bill
     * @param {{allowOversell?: boolean}} opts  when true, sells even if stock is short (stock floors at 0)
     */
    function checkout(bill, opts) {
      opts = opts || {};
      if (!bill.items || bill.items.length === 0) throw new Error('The bill is empty');
      if (bill.mode !== 'paid' && bill.mode !== 'udhar') throw new Error('Choose paid or udhar');

      // Merge duplicate lines for the same product.
      const merged = new Map();
      for (const it of bill.items) merged.set(it.productId, roundQty((merged.get(it.productId) || 0) + Number(it.qty)));
      const items = [...merged].map(([productId, qty]) => ({ productId, qty }));

      const priced = priceBill(items);
      const s = clone();
      const shortfalls = [];

      for (const line of priced.lines) {
        const p = requireProduct(s, line.productId);
        let need = line.qty;
        for (const b of sortedBatches(p)) {
          if (need <= 0) break;
          const live = p.batches.find((x) => x.id === b.id);
          const take = Math.min(live.qty, need);
          live.qty = roundQty(live.qty - take);
          need = roundQty(need - take);
        }
        if (need > 0) {
          if (!opts.allowOversell) {
            throw new Error('Only ' + stockOf(state.products.find((x) => x.id === p.id)) + ' ' + p.unit + ' of ' + p.name + ' in stock');
          }
          shortfalls.push({ productId: p.id, name: p.name, short: need });
        }
        p.batches = p.batches.filter((b) => b.qty > 0);
      }

      const sale = {
        id: uid('s_'),
        at: new Date().toISOString(),
        lines: priced.lines,
        total: priced.total,
        status: bill.mode,
        customerId: null,
        shortfalls,
      };

      if (bill.mode === 'udhar') {
        let customer;
        if (bill.customerId) {
          customer = requireCustomer(s, bill.customerId);
        } else if (bill.newCustomer) {
          customer = buildCustomer(s, bill.newCustomer, 0);
          s.customers.push(customer);
        } else {
          throw new Error('Choose who this udhar is for');
        }
        sale.customerId = customer.id;
        customer.balance = round2(customer.balance + sale.total);
        customer.ledger.push({
          id: uid('l_'),
          at: sale.at,
          type: 'purchase',
          amount: sale.total,
          saleId: sale.id,
          items: priced.lines.map((l) => ({ name: l.name, qty: l.qty, unit: l.unit, amount: l.amount })),
          note: '',
        });
      }

      s.sales.push(sale);
      commit(s);

      const lowNow = priced.lines
        .map((l) => state.products.find((p) => p.id === l.productId))
        .filter((p) => p && isLow(p));
      return { sale, lowStock: lowNow };
    }

    // ------------------------------------------------------------------- udhar
    function buildCustomer(s, input, openingAmount) {
      const name = cleanText(input.name);
      if (!name) throw new Error('Name is required');
      return {
        id: uid('c_'),
        name,
        phone: cleanText(input.phone),
        address: cleanText(input.address),
        balance: round2(openingAmount),
        ledger: [],
        createdAt: new Date().toISOString(),
      };
    }

    /**
     * Create an Udhar profile. Only `name` and `amount` are required.
     * `note` (what they bought) is optional and is stored on the first ledger entry.
     */
    function addCustomer(input) {
      const amount = Number(input.amount);
      if (!isNum(amount) || amount <= 0) throw new Error('Amount owed is required and must be more than 0');
      const s = clone();
      const c = buildCustomer(s, input, amount);
      c.ledger.push({ id: uid('l_'), at: new Date().toISOString(), type: 'manual', amount: round2(amount), note: cleanText(input.note), items: [] });
      s.customers.push(c);
      commit(s);
      return c;
    }

    function updateCustomer(id, patch) {
      const s = clone();
      const c = requireCustomer(s, id);
      if ('name' in patch) {
        const name = cleanText(patch.name);
        if (!name) throw new Error('Name is required');
        c.name = name;
      }
      if ('phone' in patch) c.phone = cleanText(patch.phone);
      if ('address' in patch) c.address = cleanText(patch.address);
      commit(s);
      return c;
    }

    /** They bought something not through a bill (or you are adding an old debt). */
    function addUdhar(customerId, amount, note) {
      amount = Number(amount);
      if (!isNum(amount) || amount <= 0) throw new Error('Amount must be more than 0');
      const s = clone();
      const c = requireCustomer(s, customerId);
      c.balance = round2(c.balance + amount);
      c.ledger.push({ id: uid('l_'), at: new Date().toISOString(), type: 'manual', amount: round2(amount), note: cleanText(note), items: [] });
      commit(s);
      return c;
    }

    function recordPayment(customerId, amount, note) {
      amount = Number(amount);
      if (!isNum(amount) || amount <= 0) throw new Error('Amount must be more than 0');
      const s = clone();
      const c = requireCustomer(s, customerId);
      if (round2(amount) > c.balance) throw new Error('They only owe ₹' + c.balance);
      c.balance = round2(c.balance - amount);
      c.ledger.push({ id: uid('l_'), at: new Date().toISOString(), type: 'payment', amount: round2(amount), note: cleanText(note), items: [] });
      commit(s);
      return c;
    }

    function deleteCustomer(id) {
      const s = clone();
      requireCustomer(s, id);
      s.customers = s.customers.filter((c) => c.id !== id);
      commit(s);
    }

    const totalUdhar = () => round2(state.customers.reduce((a, c) => a + c.balance, 0));

    // -------------------------------------------------------- settings/backup
    function setShopName(name) {
      const s = clone();
      s.settings.shopName = cleanText(name) || 'My Shop';
      commit(s);
    }

    const exportJSON = () => JSON.stringify(state, null, 2);

    function importJSON(text) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        throw new Error('That file is not a valid backup');
      }
      if (!parsed || !Array.isArray(parsed.products) || !Array.isArray(parsed.customers) || !Array.isArray(parsed.sales)) {
        throw new Error('That file is not a DukaanScan backup');
      }
      commit(Object.assign(emptyState(), parsed));
    }

    function salesSummary(isoDay) {
      const day = isoDay || todayISO();
      const out = { paid: 0, udhar: 0, count: 0 };
      state.sales.forEach((sale) => {
        if (todayISO(sale.at) === day) {
          out.count += 1;
          out[sale.status] = round2(out[sale.status] + sale.total);
        }
      });
      return out;
    }

    return {
      get state() { return state; },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      addProduct, updateProduct, deleteProduct, addStock, setBatchQty,
      findByCode, search, lowStockProducts, expiringBatches,
      priceBill, checkout,
      addCustomer, updateCustomer, addUdhar, recordPayment, deleteCustomer, totalUdhar,
      setShopName, exportJSON, importJSON, salesSummary,
    };
  }

  return { createStore, stockOf, sortedBatches, isLow, round2, roundQty, todayISO, addDaysISO };
});
