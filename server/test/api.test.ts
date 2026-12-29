// End-to-end API test against a running server (BRD 10.3 acceptance checklist).
// Run: API_URL=http://localhost:3000 OWNER_MOBILE=7020861805 OWNER_PASSWORD=... npm test
// Skipped automatically when API_URL is not set.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const API = process.env.API_URL;
const skip = !API;

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data: data as any, headers: res.headers };
}

const rnd = () => String(6 + Math.floor(Math.random() * 4)) + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
const pin = () => String(400000 + Math.floor(Math.random() * 99999));

let owner = '';
let staff = '';
let staffId = 0;
const staffMobile = rnd();

function order(extra: Record<string, unknown> = {}) {
  const m = rnd();
  return {
    ship_name: 'Test Customer',
    address: 'Vill Tekumatla, Jaipur mandal',
    pincode: pin(),
    mobile1: m,
    payment_type: 'PREPAID',
    amount: 1299,
    size: '10',
    note: 'RED KURUNDWAD',
    raw_message: `Naam - Test\nMobile ${m}\n${randomUUID()}`,
    client_request_id: randomUUID(),
    ...extra,
  };
}

before(async () => {
  if (skip) return;
  const r = await call('POST', '/auth/login', { mobile: process.env.OWNER_MOBILE, password: process.env.OWNER_PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  owner = r.data.token;
});

test('owner adds staff; staff must change temp password first', { skip }, async () => {
  const add = await call('POST', '/users', { name: 'Rahul', mobile: staffMobile, tempPassword: 'temp123' }, owner);
  assert.equal(add.status, 201, JSON.stringify(add.data));
  staffId = add.data.id;
  assert.ok(add.data.permissions.includes('ORDER_CREATE'));
  assert.ok(!add.data.permissions.includes('ORDER_DELETE'));

  const login = await call('POST', '/auth/login', { mobile: staffMobile, password: 'temp123' });
  assert.equal(login.data.mustChangePassword, true);
  const blocked = await call('GET', '/orders', undefined, login.data.token);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error.code, 'PASSWORD_CHANGE_REQUIRED');
  const ch = await call('POST', '/auth/change-password', { oldPassword: 'temp123', newPassword: 'rahul123' }, login.data.token);
  assert.equal(ch.status, 200); // answers a fresh token for this device (16 Nov 2026)
  assert.ok(ch.data.token);
  assert.equal((await call('GET', '/me', undefined, login.data.token)).status, 401, 'the temporary-password login ends');
  const again = await call('POST', '/auth/login', { mobile: staffMobile, password: 'rahul123' });
  staff = again.data.token;
  assert.equal(again.data.mustChangePassword, false);
});

test('validation: missing pincode / bad mobile', { skip }, async () => {
  const r = await call('POST', '/orders', order({ pincode: '01234', mobile1: '12345' }), staff);
  assert.equal(r.status, 400);
  assert.ok(r.data.error.fields.pincode);
  assert.ok(r.data.error.fields.mobile1);
  assert.ok(!r.data.error.fields.amount, 'amount is optional');
});

test('the same number in Mobile 1 and Mobile 2 is refused (new order and edit)', { skip }, async () => {
  const m = rnd();
  const r = await call('POST', '/orders', order({ mobile1: m, mobile2: `+91 ${m}` }), staff);
  assert.equal(r.status, 400);
  assert.match(r.data.error.fields.mobile2, /Same as Mobile 1/);
  const ok = await call('POST', '/orders', order({ mobile1: m }), staff);
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  const ed = await call('PUT', `/orders/${ok.data.id}`, { mobile2: m }, staff);
  assert.equal(ed.status, 400);
  assert.ok(ed.data.error.fields.mobile2);
});

test('pincode check: India Post list, wrong pincode (red), other district (no note)', { skip }, async () => {
  const good = await call('POST', '/pincode/check', { pincode: '413255', address: 'कोंडी गाव, उत्तर सोलापूर' }, staff);
  assert.equal(good.status, 200);
  assert.deepEqual(good.data.districts, ['Solapur']);
  assert.equal(good.data.state, 'Maharashtra');
  assert.deepEqual(good.data.warnings, []);
  const fake = await call('POST', '/pincode/check', { pincode: '413578', address: 'Raj nivas, udgir, latur' }, staff);
  assert.equal(fake.data.found, false);
  assert.equal(fake.data.warnings[0].level, 'danger');
  const other = await call('POST', '/pincode/check', { pincode: '413526', address: 'patil bunglow, malkapur, udgir, latur' }, staff);
  assert.deepEqual(other.data.warnings, []); // no orange note
  assert.equal(other.data.addressNamesOtherDistrict, true);
  const noLogin = await call('POST', '/pincode/check', { pincode: '413255' });
  assert.equal(noLogin.status, 401);
});

test('amount is optional: blank, null or missing all save, and stay blank', { skip }, async () => {
  for (const amount of ['', null, undefined]) {
    const o: any = order({ amount });
    if (amount === undefined) delete o.amount;
    delete o.payment_type;
    const r = await call('POST', '/orders', o, staff);
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.amount, null);
  }
  const withAmt = await call('POST', '/orders', order({ amount: 1599 }), staff);
  assert.equal(withAmt.data.amount, 1599);
  // Editing an order and clearing its amount keeps working
  const ed = await call('PUT', `/orders/${withAmt.data.id}`, { amount: null }, staff);
  assert.equal(ed.status, 200);
  assert.equal(ed.data.amount, null);
});

test('shipment type: missing = PREPAID; Prepaid keeps weight + booking date (printed on its label)', { skip }, async () => {
  const d = await call('POST', '/orders', order({ payment_type: undefined }), staff);
  assert.equal(d.status, 201, JSON.stringify(d.data));
  assert.equal(d.data.payment_type, 'PREPAID');
  const p = await call('POST', '/orders', order({ booking_date: '2026-11-02', weight: '800 g' }), staff);
  assert.equal(p.status, 201, JSON.stringify(p.data));
  assert.equal(p.data.booking_date, '2026-11-02');
  assert.equal(p.data.weight, '800 g');
});

test('COD: needs an amount; saves booking date, weight, size + description', { skip }, async () => {
  const none = await call('POST', '/orders', order({ payment_type: 'COD', amount: null }), staff);
  assert.equal(none.status, 400);
  assert.ok(none.data.error.fields.amount);
  const badDate = await call('POST', '/orders', order({ payment_type: 'COD', booking_date: '2026-02-30' }), staff);
  assert.equal(badDate.status, 400);
  assert.ok(badDate.data.error.fields.booking_date);

  const r = await call(
    'POST',
    '/orders',
    order({
      payment_type: 'COD',
      amount: 1299,
      booking_date: '2026-11-02',
      weight: '800 g',
      size: '8',
      note: 'pona sanke awaj',
    }),
    staff,
  );
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.payment_type, 'COD');
  assert.equal(r.data.amount, 1299);
  assert.equal(r.data.booking_date, '2026-11-02');
  assert.equal(r.data.weight, '800 g');
  assert.equal(r.data.size, '8');
  assert.equal(r.data.note, 'pona sanke awaj');

  // COD -> Prepaid keeps weight + booking date (both labels print them since 16 Nov 2026); Prepaid -> COD keeps the amount
  const pre = await call('PUT', `/orders/${r.data.id}`, { payment_type: 'PREPAID' }, staff);
  assert.equal(pre.status, 200, JSON.stringify(pre.data));
  assert.equal(pre.data.payment_type, 'PREPAID');
  assert.equal(pre.data.booking_date, '2026-11-02');
  assert.equal(pre.data.weight, '800 g');
  const back = await call('PUT', `/orders/${r.data.id}`, { payment_type: 'COD', weight: '1 kg' }, staff);
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.equal(back.data.payment_type, 'COD');
  assert.equal(back.data.weight, '1 kg');
  // COD amount cannot be cleared
  const clear = await call('PUT', `/orders/${r.data.id}`, { amount: null }, staff);
  assert.equal(clear.status, 400);

  // Prepaid and COD print together in one Word file (2 labels per page)
  const doc = await call('POST', '/labels', { orderIds: [r.data.id, (await call('POST', '/orders', order(), staff)).data.id], markPrinted: false }, owner);
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('x-page-count'), '1');
});

test('product name empty or filled both save', { skip }, async () => {
  assert.equal((await call('POST', '/orders', order(), staff)).status, 201);
  assert.equal((await call('POST', '/orders', order({ product_name: 'Kolhapuri Kurundwad' }), staff)).status, 201);
});

test('double tap Save (same client_request_id) creates one order', { skip }, async () => {
  const o = order();
  const [a, b] = await Promise.all([call('POST', '/orders', o, staff), call('POST', '/orders', o, staff)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.data.id, b.data.id);
});

test('two staff paste the same message at once: one saved, other told "Already saved by"', { skip }, async () => {
  const base = order();
  const a = { ...base, client_request_id: randomUUID() };
  const b = { ...base, client_request_id: randomUUID() };
  const [r1, r2] = await Promise.all([call('POST', '/orders', a, staff), call('POST', '/orders', b, owner)]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const dup = r1.status === 409 ? r1 : r2;
  assert.equal(dup.data.error.code, 'DUPLICATE');
  assert.match(dup.data.error.message, /Already saved by/);
});

test('same mobile + pincode in 3 days warns; Save anyway needs DUPLICATE_OVERRIDE', { skip }, async () => {
  const first = order();
  assert.equal((await call('POST', '/orders', first, staff)).status, 201);
  const second = { ...first, raw_message: 'different text ' + randomUUID(), client_request_id: randomUUID() };
  const w = await call('POST', '/orders', second, staff);
  assert.equal(w.status, 409);
  assert.equal(w.data.error.canOverride, false);
  const forced = await call('POST', '/orders', { ...second, force: true }, staff);
  assert.equal(forced.status, 403);
  const ownerForced = await call('POST', '/orders', { ...second, force: true }, owner);
  assert.equal(ownerForced.status, 201);
  assert.equal(ownerForced.data.dup_override, true);
});

test('one combined list: staff and owner see everyone\'s orders; no ORDER_VIEW_AMOUNT = no amounts; applies without re-login', { skip }, async () => {
  const ownersOrder = (await call('POST', '/orders', order(), owner)).data;
  const staffsOrder = (await call('POST', '/orders', order(), staff)).data;
  for (const tok of [staff, owner]) {
    const ids = (await call('GET', '/orders?limit=1000', undefined, tok)).data.orders.map((o: any) => o.id);
    assert.ok(ids.includes(ownersOrder.id) && ids.includes(staffsOrder.id), 'both orders in one list');
  }
  await call('PUT', `/users/${staffId}/permissions`, { codes: ['ORDER_CREATE', 'ORDER_EDIT_OWN', 'LABEL_PRINT'] }, owner);
  const list = await call('GET', '/orders', undefined, staff);
  assert.equal(list.status, 200);
  assert.ok(list.data.orders.some((o: any) => o.created_by !== staffId), 'still sees the owner\'s orders');
  assert.ok(list.data.orders.every((o: any) => !('amount' in o)));
  // Turn ORDER_CREATE off -> 403 on next action
  await call('PUT', `/users/${staffId}/permissions`, { codes: ['LABEL_PRINT'] }, owner);
  assert.equal((await call('POST', '/orders', order(), staff)).status, 403);
  // Back to defaults
  await call('PUT', `/users/${staffId}/permissions`, { codes: ['ORDER_CREATE', 'ORDER_VIEW_AMOUNT', 'ORDER_EDIT_OWN', 'LABEL_PRINT'] }, owner);
});

test('staff prints owner + staff orders together in one Word file, 2 per page', { skip }, async () => {
  const a = (await call('POST', '/orders', order(), owner)).data;
  const b = (await call('POST', '/orders', order(), staff)).data;
  const c = (await call('POST', '/orders', order({ amount: null }), owner)).data;
  const r = await call('POST', '/labels', { orderIds: [a.id, b.id, c.id] }, staff);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.headers.get('x-page-count'), '2');
  assert.match(r.headers.get('content-disposition') ?? '', /-3-orders\.docx/);
});

test('staff edits own order, cannot delete; owner deletes and restores', { skip }, async () => {
  const mine = (await call('POST', '/orders', order(), staff)).data;
  const ed = await call('PUT', `/orders/${mine.id}`, { note: 'BLACK' }, staff);
  assert.equal(ed.status, 200);
  assert.equal(ed.data.note, 'BLACK');
  assert.equal(ed.data.size, '10'); // untouched fields stay
  const ownersOrder = (await call('POST', '/orders', order(), owner)).data;
  assert.equal((await call('PUT', `/orders/${ownersOrder.id}`, { note: 'X' }, staff)).status, 403);
  assert.equal((await call('DELETE', `/orders/${mine.id}`, undefined, staff)).status, 403);
  assert.equal((await call('DELETE', `/orders/${mine.id}`, undefined, owner)).status, 204);
  assert.equal((await call('GET', `/orders/${mine.id}`, undefined, staff)).status, 404);
  assert.equal((await call('POST', `/orders/${mine.id}/restore`, undefined, owner)).status, 200);
});

test('300 orders -> one Word file with 150 pages (2 per page); reprint needs LABEL_REPRINT', { skip }, async () => {
  const ids: number[] = [];
  for (let i = 0; i < 300; i += 25) {
    const batch = await Promise.all(Array.from({ length: 25 }, () => call('POST', '/orders', order(), owner)));
    ids.push(...batch.map((b) => b.data.id));
  }
  const t = Date.now();
  const r = await call('POST', '/labels', { orderIds: ids, markPrinted: true }, staff);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-page-count'), '150');
  assert.match(r.headers.get('content-disposition') ?? '', /labels-\d{4}-\d{2}-\d{2}-300-orders\.docx/);
  assert.ok((r.data as Buffer).subarray(0, 2).toString() === 'PK', 'docx is a zip');
  assert.ok(Date.now() - t < 10_000, 'under 10 seconds');
  if (process.env.SAVE_DOCX) (await import('node:fs')).writeFileSync(process.env.SAVE_DOCX, r.data);
  const again = await call('POST', '/labels', { orderIds: ids.slice(0, 2) }, staff);
  assert.equal(again.status, 403);
  const ownerAgain = await call('POST', '/labels', { orderIds: ids.slice(0, 2) }, owner);
  assert.equal(ownerAgain.status, 200);
  const printed = await call('GET', `/orders/${ids[0]}`, undefined, owner);
  assert.equal(printed.data.is_printed, true);
});

test('Select all: /orders/ids returns every matching order (not just one page); staff skip printed', { skip }, async () => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const list = await call('GET', `/orders?from=${day}&to=${day}&limit=5&page=1`, undefined, owner);
  assert.equal(list.data.orders.length, Math.min(5, list.data.total));
  const ids = await call('GET', `/orders/ids?from=${day}&to=${day}`, undefined, owner);
  assert.equal(ids.data.ids.length, list.data.total); // owner can reprint: all of them
  const sIds = await call('GET', `/orders/ids?from=${day}&to=${day}`, undefined, staff);
  const notPrinted = await call('GET', `/orders?from=${day}&to=${day}&printed=no&limit=1`, undefined, staff);
  assert.equal(sIds.data.ids.length, notPrinted.data.total); // staff: printed ones left out
});

test('Excel export (.xlsx): owner gets every matching order with all details, staff cannot', { skip }, async () => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const r = await call('GET', `/orders/export?from=${day}&to=${day}`, undefined, owner);
  assert.equal(r.status, 200);
  const buf = Buffer.from(r.data);
  assert.equal(buf.subarray(0, 2).toString(), 'PK'); // a zip = real .xlsx
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buf);
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  for (const h of ['Order #', 'Date', 'Customer', 'Mobile 1', 'Product', 'Size', 'Pairs', 'Note', 'Amount', 'Weight', 'Booking date'])
    assert.ok(sheet.includes(`>${h}<`), h);
  assert.ok(sheet.includes('<cols>') && sheet.includes('state="frozen"'));
  const list = await call('GET', `/orders?from=${day}&to=${day}&limit=1`, undefined, owner);
  assert.equal((sheet.match(/<row /g) ?? []).length - 1, list.data.total);
  // mobile numbers are text, never numbers (no 9E+09)
  const o = list.data.orders[0];
  assert.ok(sheet.includes(`t="inlineStr"><is><t xml:space="preserve">${o.mobile1}</t>`));
  assert.equal((await call('GET', `/orders/export?from=${day}&to=${day}`, undefined, staff)).status, 403);
});

test('Post Office screen: owner only, COD first, barcodes and weights saved once each, then in the Excel', { skip }, async () => {
  const mk = async (x: Record<string, unknown>) => (await call('POST', '/orders', { ...order(x), client_request_id: randomUUID() }, owner)).data;
  const code = () => `EY${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}IN`;
  const a = await mk({ ship_name: 'Post First', payment_type: 'COD', amount: 1799, weight: '800 g' });
  const b = await mk({ ship_name: 'Post Second' });
  const c = await mk({ ship_name: 'Post Not Printed', payment_type: 'COD', amount: 999 });
  const ids = [b.id, a.id];
  // no label printed = not in the sheet (client, 29 Dec 2026)
  const early = await call('POST', '/post/excel', { orderIds: ids }, owner);
  assert.equal(early.status, 400);
  assert.match(JSON.stringify(early.data), /2 of these orders are not printed yet/);
  assert.equal((await call('POST', '/labels', { orderIds: ids }, owner)).status, 200);
  for (const [m, p, body] of [['GET', 'list', undefined], ['PUT', 'item', { id: a.id, barcode: null, grams: null }], ['POST', 'excel', { orderIds: ids }]] as const) {
    assert.equal((await call(m, `/post/${p}`, body, staff)).status, 403, p);
    assert.equal((await call(m, `/post/${p}`, body)).status, 401, p);
  }
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const l = (await call('GET', '/post/list', undefined, owner)).data; // no dates: the last day with printed orders
  assert.ok(!l.items.some((i: any) => i.id === c.id) && l.notPrinted.COD >= 1);
  assert.equal((await call('POST', '/post/excel', { orderIds: [a.id, c.id] }, owner)).status, 400);
  assert.deepEqual([l.from, l.to], [day, day]);
  const types = l.items.map((i: any) => i.payment_type).join();
  assert.match(types, /^(COD,?)+(PREPAID,?)+$/); // both together, COD first
  assert.deepEqual((await call('GET', `/post/list?from=${day}&to=${day}`, undefined, owner)).data.items, l.items);
  assert.equal((await call('GET', '/post/list?from=2001-01-01&to=2001-01-02', undefined, owner)).data.items.length, 0);
  assert.equal((await call('GET', '/post/list?from=2026-13-45&to=x', undefined, owner)).status, 400);
  assert.deepEqual(l.items.filter((i: any) => ids.includes(i.id)).map((i: any) => [i.id, i.payment_type, i.amount, i.barcode, i.grams]), [[a.id, 'COD', 1799, null, 800], [b.id, 'PREPAID', null, null, null]]);
  const c1 = code();
  const put = (id: number, barcode: string | null, grams: number | null) => call('PUT', '/post/item', { id, barcode, grams }, owner);
  assert.deepEqual((await put(a.id, c1.slice(2, 11), 800)).data, { barcode: c1, grams: 800 }); // only the 9 digits
  const dup = await put(b.id, c1.toLowerCase(), 990);
  assert.equal(dup.status, 409);
  assert.match(dup.data.error.message, /Already used for Post First/);
  assert.equal((await put(b.id, 'EY12', 990)).status, 400);
  assert.equal((await put(b.id, null, 5)).status, 400);
  const c2 = code();
  assert.equal((await put(b.id, c2, 990)).status, 200);
  assert.equal((await call('GET', `/orders/${b.id}`, undefined, owner)).data.weight, '990 g'); // also on the label
  assert.equal((await call('GET', `/orders/${a.id}`, undefined, owner)).data.weight, '800 g');
  const r = await call('POST', '/post/excel', { orderIds: ids }, owner);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-file-name')!, /^SP COD \d\d\.\d\d\.\d{4}\.xlsx$/);
  const JSZip = (await import('jszip')).default;
  const x = await (await JSZip.loadAsync(Buffer.from(r.data))).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.ok(x.indexOf(c1) > 0 && x.indexOf(c1) < x.indexOf('Post First') && x.indexOf('Post First') < x.indexOf(c2));
  assert.equal((await call('POST', '/post/excel', { orderIds: [a.id, 99999999] }, owner)).status, 400);
  assert.equal((await call('POST', '/post/excel', { orderIds: [] }, owner)).status, 400);
  // a deleted order gives its barcode free
  assert.equal((await call('DELETE', `/orders/${b.id}`, undefined, owner)).status, 204);
  assert.equal((await put(a.id, c2, 800)).status, 200);
});

test('stats for home screens', { skip }, async () => {
  const s = await call('GET', '/stats', undefined, owner);
  assert.equal(s.status, 200);
  assert.ok(s.data.ordersToday > 0);
  assert.ok(s.data.staffToday.length > 0);
});

test('deactivated staff: next call 401, cannot log in', { skip }, async () => {
  await call('PATCH', `/users/${staffId}`, { isActive: false }, owner);
  assert.equal((await call('GET', '/orders', undefined, staff)).status, 401);
  assert.equal((await call('POST', '/auth/login', { mobile: staffMobile, password: 'rahul123' })).status, 401);
  await call('PATCH', `/users/${staffId}`, { isActive: true }, owner);
});

test('5 wrong passwords lock the mobile for 15 minutes', { skip }, async () => {
  const m = rnd();
  await call('POST', '/users', { name: 'Lock Test', mobile: m, tempPassword: 'temp123' }, owner);
  for (let i = 0; i < 4; i++) assert.equal((await call('POST', '/auth/login', { mobile: m, password: 'wrong' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { mobile: m, password: 'wrong' })).status, 423);
  assert.equal((await call('POST', '/auth/login', { mobile: m, password: 'temp123' })).status, 423);
});

test('shop details: staff cannot edit', { skip }, async () => {
  const shop = (await call('GET', '/shop', undefined, staff)).data;
  assert.equal(shop.shop_name, 'PRASAD SHOES');
  assert.equal((await call('PUT', '/shop', shop, staff)).status, 403);
  assert.equal((await call('PUT', '/shop', shop, owner)).status, 200);
});

test('Print (owner only): one-time print page, same labels as Word, orders marked printed', { skip }, async () => {
  const a = await call('POST', '/orders', order({ ship_name: 'Print Prepaid' }), owner);
  const b = await call('POST', '/orders', order({ ship_name: 'Print COD', payment_type: 'COD', amount: 1999, size: '8', note: 'pona sanke awaj' }), owner);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const ids = [a.data.id, b.data.id];
  // staff cannot use Print, even calling the API directly; not logged in = 401
  assert.equal((await call('POST', '/labels/print', { orderIds: ids }, staff)).status, 403);
  assert.equal((await call('POST', '/labels/print', { orderIds: ids })).status, 401);
  const r = await call('POST', '/labels/print', { orderIds: ids }, owner);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.orders, 2);
  assert.equal(r.data.pages, 1);
  assert.match(r.data.url, /^\/api\/print\/[\w-]{20,}$/);
  // the page itself needs no login (the random key is the permission), and works only once
  const page = await fetch(`${API}${r.data.url}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const s of ['TO, Print Prepaid', 'TO, Print COD', 'COD FOR RUPEES : 1999/-ONE THOUSAND NINE HUNDRED NINETY NINE ONLY', 'COD 1999 (Size 8 pona sanke awaj)', 'From :-', '@page { size: A4 portrait']) {
    assert.ok(html.includes(s), `${s} in the print page`);
  }
  assert.equal((await fetch(`${API}${r.data.url}`)).status, 404, 'second open: expired');
  assert.equal((await fetch(`${API}/api/print/not-a-real-key`)).status, 404);
  // marked printed, like Download Word
  for (const id of ids) assert.equal((await call('GET', `/orders/${id}`, undefined, owner)).data.is_printed, true);
});

test('Prepaid and COD are listed separately: type filter on list, Select all, counts, Home stats, Excel name', { skip }, async () => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const c = await call('POST', '/orders', order({ ship_name: 'Type COD', payment_type: 'COD', amount: 999 }), owner);
  const p = await call('POST', '/orders', order({ ship_name: 'Type Prepaid', weight: '700 g' }), owner);
  assert.equal(p.data.weight, '700 g'); // Prepaid keeps a weight
  const qs = `from=${day}&to=${day}`;
  const cod = await call('GET', `/orders?${qs}&type=COD`, undefined, owner);
  const pre = await call('GET', `/orders?${qs}&type=PREPAID`, undefined, owner);
  assert.ok(cod.data.orders.every((o: any) => o.payment_type === 'COD'));
  assert.ok(pre.data.orders.every((o: any) => o.payment_type === 'PREPAID'));
  assert.ok(cod.data.orders.some((o: any) => o.id === c.data.id) && !cod.data.orders.some((o: any) => o.id === p.data.id));
  assert.equal(cod.data.counts.COD, cod.data.total);
  assert.equal(cod.data.counts.PREPAID, pre.data.total);
  const ids = await call('GET', `/orders/ids?${qs}&type=PREPAID`, undefined, owner);
  assert.ok(ids.data.ids.includes(p.data.id) && !ids.data.ids.includes(c.data.id));
  const all = await call('GET', '/stats', undefined, owner);
  const sc = await call('GET', '/stats?type=COD', undefined, owner);
  const sp = await call('GET', '/stats?type=PREPAID', undefined, owner);
  assert.equal(sc.data.ordersToday + sp.data.ordersToday, all.data.ordersToday);
  assert.equal(sc.data.notPrinted + sp.data.notPrinted, all.data.notPrinted);
  assert.ok(sc.data.myRecent.every((o: any) => o.payment_type === 'COD'));
  const x = await call('GET', `/orders/export?${qs}&type=COD`, undefined, owner);
  assert.equal(x.status, 200);
  assert.equal(x.headers.get('x-file-name'), `orders-cod-${day}-to-${day}.xlsx`);
});

test('Sessions end: password change, owner reset and Log out (16 Nov 2026)', { skip }, async () => {
  const m = rnd();
  const add = await call('POST', '/users', { name: 'Session Test', mobile: m, tempPassword: 'temp123' }, owner);
  assert.equal(add.status, 201, JSON.stringify(add.data));
  const t0 = (await call('POST', '/auth/login', { mobile: m, password: 'temp123' })).data.token;
  // change password: this device gets a fresh token, every older token ends
  const other = (await call('POST', '/auth/login', { mobile: m, password: 'temp123' })).data.token; // a 2nd device
  const ch = await call('POST', '/auth/change-password', { oldPassword: 'temp123', newPassword: 'staff123' }, t0);
  assert.equal(ch.status, 200, JSON.stringify(ch.data));
  assert.equal((await call('GET', '/me', undefined, t0)).status, 401);
  assert.equal((await call('GET', '/me', undefined, other)).status, 401);
  const fresh = ch.data.token as string;
  assert.equal((await call('GET', '/orders?limit=1', undefined, fresh)).status, 200);

  // Log out ends only that device
  const phone = (await call('POST', '/auth/login', { mobile: m, password: 'staff123' })).data.token;
  assert.equal((await call('POST', '/auth/logout', undefined, phone)).status, 204);
  assert.equal((await call('GET', '/me', undefined, phone)).status, 401);
  assert.equal((await call('POST', '/auth/logout', undefined, phone)).status, 401);
  assert.equal((await call('GET', '/me', undefined, fresh)).status, 200, 'the other device stays logged in');

  // owner resets the password: the staff member is logged out everywhere
  assert.equal((await call('PATCH', `/users/${add.data.id}`, { resetPassword: 'temp456' }, owner)).status, 200);
  assert.equal((await call('GET', '/me', undefined, fresh)).status, 401);

  // a broken token = 401
  assert.equal((await call('GET', '/me', undefined, 'not.a.token')).status, 401);
});

test('10 pairs in one order: long Size and Note save, the label prints them all (17 Nov 2026)', { skip }, async () => {
  const sizes = [7, 8, 8, 9, 10, 11, 6, 7, 9, 10];
  const note = sizes.map((n, i) => `Size ${n} kolhapuri kapshi ${i + 1}`).join(', ');
  assert.ok(note.length > 250 && note.length <= 500);
  const r = await call('POST', '/orders', order({ ship_name: 'Ten Pairs', payment_type: 'COD', amount: 15990, size: sizes.join(', '), note }), owner);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.size, sizes.join(', '));
  const p = await call('POST', '/labels/print', { orderIds: [r.data.id], markPrinted: false }, owner);
  const html = await (await fetch(`${API}${p.data.url}`)).text();
  assert.ok(html.includes('Size 10 kolhapuri kapshi 10'), 'the last pair is on the label');
  assert.equal((await call('POST', '/orders', order({ note: 'x'.repeat(501) }), owner)).status, 400);
});

test('more mobiles: saved, searchable, printed on the label; a wrong number is refused (18 Nov 2026)', { skip }, async () => {
  const r = await call('POST', '/orders', order({ ship_name: 'Three Mobiles', mobile_more: '92727 41689, 9822000099' }), owner);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.mobile_more, '9272741689, 9822000099');
  const s = await call('GET', '/orders?q=9822000099', undefined, owner);
  assert.ok(s.data.orders.some((o: { id: number }) => o.id === r.data.id), 'found by the 3rd number');
  const p = await call('POST', '/labels/print', { orderIds: [r.data.id], markPrinted: false }, owner);
  const html = await (await fetch(`${API}${p.data.url}`)).text();
  assert.ok(html.includes('9272741689, 9822000099'), 'all numbers on the label');
  assert.equal((await call('POST', '/orders', order({ mobile_more: '12345' }), owner)).status, 400);
  const e = await call('PUT', `/orders/${r.data.id}`, { mobile_more: '' }, owner);
  assert.equal(e.status, 200);
  assert.equal(e.data.mobile_more, null);
});
