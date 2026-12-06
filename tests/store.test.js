const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore, stockOf, addDaysISO, todayISO } = require('../src/store.js');

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) };
}
const fresh = () => createStore(memoryStorage());

test('auto-generates one unique barcode per product, independent of expiry', () => {
  const st = fresh();
  const a = st.addProduct({ name: 'Tomato', price: 40, unit: 'kg' });
  const b = st.addProduct({ name: 'Onion', price: 30, unit: 'kg' });
  assert.notEqual(a.code, b.code);
  st.addStock(a.id, 10, '2026-12-10');
  st.addStock(a.id, 5, '2026-12-20');
  assert.equal(st.findByCode(a.code).batches.length, 2); // two batches, still one barcode
});

test('bulk purchase: one batch with one expiry date and a note; same expiry tops it up', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Maggi', price: 14, qty: 200, expiry: '2027-03-01', batchLabel: 'Invoice 4471' });
  assert.equal(st.state.products[0].batches.length, 1);
  assert.equal(st.state.products[0].batches[0].label, 'Invoice 4471');
  st.addStock(p.id, 100, '2027-03-01', 'Invoice 4471'); // same batch: top up
  assert.equal(st.state.products[0].batches.length, 1);
  assert.equal(stockOf(st.state.products[0]), 300);
  st.addStock(p.id, 50, '2027-03-01', 'Invoice 4502'); // same date, different purchase: separate batch
  assert.equal(st.state.products[0].batches.length, 2);
  st.checkout({ items: [{ productId: p.id, qty: 310 }], mode: 'paid' });
  assert.equal(stockOf(st.state.products[0]), 40);
});

test('custom (manufacturer) barcode is accepted and must be unique', () => {
  const st = fresh();
  st.addProduct({ name: 'Biscuit', price: 10, code: '8901234567890' });
  assert.throws(() => st.addProduct({ name: 'Biscuit 2', price: 10, code: '8901234567890' }), /already uses/);
});

test('validation: name and price are required', () => {
  const st = fresh();
  assert.throws(() => st.addProduct({ name: ' ', price: 1 }), /name/i);
  assert.throws(() => st.addProduct({ name: 'x', price: -1 }), /Price/);
  assert.throws(() => st.addProduct({ name: 'x', price: 'abc' }), /Price/);
  assert.throws(() => st.addProduct({ name: 'x', price: '' }), /Price is required/);
  assert.throws(() => st.addProduct({ name: 'x' }), /Price is required/);
});

test('selling 15 of 200 tomatoes leaves 185 and cancel changes nothing', () => {
  const st = fresh();
  const t = st.addProduct({ name: 'Tomato', price: 5, unit: 'pc', qty: 200 });
  // Cancel = never call checkout. Stock unchanged.
  assert.equal(stockOf(st.state.products[0]), 200);
  const { sale } = st.checkout({ items: [{ productId: t.id, qty: 15 }], mode: 'paid' });
  assert.equal(stockOf(st.state.products[0]), 185);
  assert.equal(sale.total, 75);
  assert.equal(sale.status, 'paid');
});

test('stock is deducted from the earliest-expiring batch first', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Milk', price: 20, qty: 5, expiry: '2026-12-20' });
  st.addStock(p.id, 5, '2026-12-08');
  st.addStock(p.id, 5, null);
  st.checkout({ items: [{ productId: p.id, qty: 7 }], mode: 'paid' });
  const batches = st.state.products[0].batches;
  const byExpiry = Object.fromEntries(batches.map((b) => [b.expiry, b.qty]));
  assert.equal(byExpiry['2026-12-08'], undefined); // fully used and removed
  assert.equal(byExpiry['2026-12-20'], 3);
  assert.equal(byExpiry['null'], 5);
});

test('duplicate lines for the same product are merged', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Rice', price: 60, unit: 'kg', qty: 10 });
  const { sale } = st.checkout({ items: [{ productId: p.id, qty: 1 }, { productId: p.id, qty: 2.5 }], mode: 'paid' });
  assert.equal(sale.lines.length, 1);
  assert.equal(sale.lines[0].qty, 3.5);
  assert.equal(stockOf(st.state.products[0]), 6.5);
});

test('overselling is blocked unless explicitly allowed', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Egg', price: 7, qty: 3 });
  assert.throws(() => st.checkout({ items: [{ productId: p.id, qty: 5 }], mode: 'paid' }), /Only 3/);
  assert.equal(stockOf(st.state.products[0]), 3); // nothing changed
  const { sale } = st.checkout({ items: [{ productId: p.id, qty: 5 }], mode: 'paid' }, { allowOversell: true });
  assert.equal(stockOf(st.state.products[0]), 0);
  assert.equal(sale.shortfalls[0].short, 2);
});

test('low-stock reminder fires at the custom threshold', () => {
  const st = fresh();
  const t = st.addProduct({ name: 'Tomato', price: 40, unit: 'kg', qty: 20, lowStockAt: 5 });
  let r = st.checkout({ items: [{ productId: t.id, qty: 10 }], mode: 'paid' });
  assert.equal(r.lowStock.length, 0); // 10 left
  r = st.checkout({ items: [{ productId: t.id, qty: 6 }], mode: 'paid' });
  assert.equal(r.lowStock.length, 1); // 4 left <= 5
  assert.equal(r.lowStock[0].name, 'Tomato');
  assert.equal(st.lowStockProducts().length, 1);
  st.updateProduct(t.id, { lowStockAt: 2 }); // customise
  assert.equal(st.lowStockProducts().length, 0);
});

test('expiring batches include expired and soon-to-expire only', () => {
  const st = fresh();
  const today = todayISO();
  const p = st.addProduct({ name: 'Curd', price: 30, qty: 2, expiry: addDaysISO(today, -1) });
  st.addStock(p.id, 2, addDaysISO(today, 2));
  st.addStock(p.id, 2, addDaysISO(today, 30));
  const list = st.expiringBatches(3);
  assert.equal(list.length, 2);
  assert.equal(list[0].expired, true);
  assert.equal(list[1].expired, false);
});

test('udhar from a bill creates a profile and increases what they owe', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Sugar', price: 45, unit: 'kg', qty: 10 });
  const { sale } = st.checkout({
    items: [{ productId: p.id, qty: 2 }],
    mode: 'udhar',
    newCustomer: { name: 'Ramesh' }, // phone + address optional
  });
  const c = st.state.customers[0];
  assert.equal(c.name, 'Ramesh');
  assert.equal(c.phone, '');
  assert.equal(c.balance, 90);
  assert.equal(c.ledger[0].items[0].name, 'Sugar');
  assert.equal(sale.customerId, c.id);
  assert.equal(stockOf(st.state.products[0]), 8);
  assert.equal(st.totalUdhar(), 90);
});

test('udhar on an existing customer accumulates; payments reduce it', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Tea', price: 100, qty: 10 });
  const c = st.addCustomer({ name: 'Sita', amount: 50, phone: '99999', note: 'old tab: 2 packets of tea' });
  st.checkout({ items: [{ productId: p.id, qty: 1 }], mode: 'udhar', customerId: c.id });
  assert.equal(st.state.customers[0].balance, 150);
  st.recordPayment(c.id, 120, 'cash');
  assert.equal(st.state.customers[0].balance, 30);
  assert.throws(() => st.recordPayment(c.id, 31), /only owe/);
  st.addUdhar(c.id, 10, 'soap');
  assert.equal(st.state.customers[0].balance, 40);
  assert.equal(st.state.customers[0].ledger.length, 4);
});

test('customer needs a name and a positive amount, nothing else', () => {
  const st = fresh();
  assert.throws(() => st.addCustomer({ name: '', amount: 10 }), /Name/);
  assert.throws(() => st.addCustomer({ name: 'A' }), /Amount/);
  assert.throws(() => st.addCustomer({ name: 'A', amount: 0 }), /Amount/);
  const c = st.addCustomer({ name: 'A', amount: 10 });
  assert.equal(c.phone, '');
  assert.equal(c.address, '');
});

test('failed udhar checkout does not leave half-applied changes', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Tea', price: 100, qty: 10 });
  assert.throws(() => st.checkout({ items: [{ productId: p.id, qty: 1 }], mode: 'udhar' }), /who/);
  assert.equal(stockOf(st.state.products[0]), 10);
  assert.equal(st.state.sales.length, 0);
});

test('data persists via storage and survives a reload', () => {
  const storage = memoryStorage();
  const a = createStore(storage);
  a.addProduct({ name: 'Salt', price: 20, qty: 4 });
  const b = createStore(storage);
  assert.equal(b.state.products[0].name, 'Salt');
});

test('backup export/import round trip, and bad files are rejected', () => {
  const a = fresh();
  a.addProduct({ name: 'Salt', price: 20, qty: 4 });
  const b = fresh();
  b.importJSON(a.exportJSON());
  assert.equal(b.state.products.length, 1);
  assert.throws(() => b.importJSON('not json'), /valid backup/);
  assert.throws(() => b.importJSON('{"x":1}'), /DukaanScan backup/);
});

test('fractional quantities and money rounding', () => {
  const st = fresh();
  const p = st.addProduct({ name: 'Tomato', price: 33.33, unit: 'kg', qty: 5 });
  const { sale } = st.checkout({ items: [{ productId: p.id, qty: 0.3 }], mode: 'paid' });
  assert.equal(sale.total, 10);
  assert.equal(stockOf(st.state.products[0]), 4.7);
});
