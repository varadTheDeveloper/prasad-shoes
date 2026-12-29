// Run: npm test. The India Post booking sheet ("Post Office Excel").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { cleanBarcode, cleanGrams } from '../../shared/barcode';
import { addressLines, buildPostExcel, postRow, weightGrams, type PostOrder } from '../src/services/postExcel';

const base: PostOrder = {
  ship_name: 'Veeresh', address: 'Type 7 h no 217 RTPS COLONY SHAKTINAGAR TQ RAICHUR', landmark: null, district: 'Raichur', state: 'karnatka',
  pincode: '584170', mobile1: '8867626576', payment_type: 'COD', amount: '1799.00', weight: '800 g',
};

test('weight in grams; empty when it is not clear', () => {
  const ok: [string, number][] = [['800 g', 800], ['800', 800], ['990gm', 990], ['1.2 kg', 1200], ['1kg 200g', 1200], ['1 KG', 1000], ['1,200 grams', 1200], ['८०० g', 800]];
  for (const [s, g] of ok) assert.equal(weightGrams(s), g, s);
  for (const s of ['', null, '1.2', '2 boxes', 'heavy', '99999999']) assert.equal(weightGrams(s), null, String(s));
});

test('barcode: spaces, small letters or only the 9 digits are fine; anything else is refused', () => {
  for (const s of ['EY585201264IN', 'ey 585201264 in', ' 585201264 ', 'EY-585201264-IN']) assert.equal(cleanBarcode(s), 'EY585201264IN', s);
  assert.equal(cleanBarcode('EM395240214IN'), 'EM395240214IN');
  for (const s of ['', '58520126', '5852012645', 'EY585201264', 'EY585201264US', 'hello']) assert.equal(cleanBarcode(s), null, s);
  assert.deepEqual(['800', ' 1200 ', '19', '35001', '1.2', '800g', ''].map(cleanGrams), [800, 1200, null, null, null, null, null]);
});

test('client 29 Dec 2026: address line 1 = the pincode\'s area, line 2 = its city', () => {
  const lines = (pincode: string, address: string, landmark: string | null = null) => addressLines({ pincode, address, landmark }, 'x');
  // the area the customer named
  assert.deepEqual(lines('584170', 'Type 7 h no 217 RTPS COLONY SHAKTINAGAR TQ RAICHUR'), ['Shaktinagar', 'Raichur']);
  assert.deepEqual(lines('411014', 'Flat 4, vimannagar, Pune'), ['Viman Nagar', 'Pune']);
  assert.deepEqual(lines('226201', 'House no.60 Basera colony', 'BNCET college bakshi ka talab Lucknow'), ['Bakshi Ka Talab', 'Lucknow']);
  // none named (or written in Marathi): the pincode's main place
  assert.deepEqual(lines('570026', 'House 12'), ['Bogadi', 'Mysuru']);
  assert.deepEqual(lines('416410', 'घर नं. ५'), ['Miraj', 'Sangli']);
  assert.deepEqual(lines('423203', 'Gate No. 38/2, Sayyad Park'), ['Malegaon', 'Nashik']);
  assert.deepEqual(lines('411061', 'x'), ['Pimple Gurav', 'Pune']);
  assert.deepEqual(lines('413512', 'Main road, Latur'), ['Latur', 'Latur']);
  assert.deepEqual(lines('400067', 'x'), ['Kandivali West', 'Mumbai']);
  assert.deepEqual(lines('411045', 'x'), ['Baner', 'Pune']); // not "N.I.A."
});

test('pincode not in the list: the address in two short lines, cut between words, never empty', () => {
  const pincode = '199999';
  assert.deepEqual(addressLines({ pincode, address: 'Bogadi', landmark: null }, 'Mysuru'), ['Bogadi', 'Mysuru']);
  assert.deepEqual(addressLines({ pincode, address: 'Flat 4, Shivaji Road', landmark: 'near school 🏥' }, 'Pune'), ['Flat 4, Shivaji Road, near school', 'Pune']);
  const [a, b] = addressLines({ pincode, address: 'Gate No. 38/2, House No. 289/200, Sayyad Park,\nDeregaon, VTC: Malegaon, Post Office: Malegaon', landmark: 'behind the old bus stand and the big mosque' }, 'Nashik');
  assert.equal(a, 'Gate No. 38/2, House No. 289/200, Sayyad Park');
  assert.equal(b, 'Deregaon, VTC: Malegaon, Post Office: Malegaon');
  for (const l of addressLines({ pincode, address: 'x'.repeat(300), landmark: null }, 'Pune')) assert.ok(l.length <= 50 && l);
});

test('every pincode in the list gives a filled area and city, 50 letters at most', () => {
  const { pins } = JSON.parse(readFileSync(path.join(__dirname, '..', 'data', 'pincodes.json'), 'utf8')) as { pins: Record<string, [string]> };
  for (const [pincode, [d]] of Object.entries(pins)) {
    if (!d) continue;
    const l = addressLines({ pincode, address: 'x', landmark: null }, '');
    assert.ok(l.every((s) => s.trim() && s.length <= 50), `${pincode} ${l}`);
  }
});

test('one row: 46 cells, COD amount as a number, barcode empty, fixed box and sender, state spelled right', () => {
  const r = postRow(base, 1);
  assert.equal(r.length, 46);
  assert.deepEqual(r.slice(0, 6), [1, null, 800, 'Raichur', 584170, 'Veeresh']);
  assert.deepEqual([r[9], r[10], r[11], r[14], r[15]], [false, 7020861805, 8867626576, 'COD', 1799]);
  assert.deepEqual([r[19], r[20], r[21], r[26], r[28], r[29], r[30]], [33, 21, 6, 'Prasad Shoes', 'PUNE', 'MAHARASHTRA', 411002]);
  assert.deepEqual([r[36], r[41], r[43], r[44]], ['Karnataka', false, 'PUNE', 'MAHARASHTRA']);
  const p = postRow({ ...base, payment_type: 'PREPAID', district: null, state: null, weight: null }, 2);
  assert.deepEqual([p[2], p[3], p[14], p[15], p[36]], [null, 'Raichur', null, null, 'Karnataka']);
});

test('the file: same sheet name, headings in rows 2-6, column names in row 7, parcels from row 8', async () => {
  const { file, name } = await buildPostExcel([base, { ...base, ship_name: 'A & B <Shop>', weight: null }], '2026-12-21');
  assert.equal(name, 'SP COD 21.12.2026.xlsx');
  const zip = await JSZip.loadAsync(file);
  const x = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(await zip.file('xl/workbook.xml')!.async('string'), /name="ArticleDetails"/);
  assert.ok(x.includes('Date : 21.12.2026') && x.includes('Customer ID : 1634841966 , Contract ID - 41282773'));
  assert.match(x, /<c r="B7"[^>]*><is><t[^>]*>BARCODE NO</);
  assert.match(x, /<c r="AT7"[^>]*><is><t[^>]*>SENDER ADD LINE 3</);
  assert.match(x, /<c r="B8" s="6"\/>/); // barcode: empty, with its border
  assert.match(x, /<c r="J8" s="6" t="b"><v>0<\/v>/); // FALSE
  assert.ok(x.includes('A &amp; B &lt;Shop&gt;') && !x.includes('r="10"'));
});

test('client 29 Dec 2026: COD parcels first, then 15 empty rows for his website orders, then PREPAID without a price; serial numbers run on', async () => {
  const p = (n: string) => ({ ...base, ship_name: n, payment_type: 'PREPAID' as const, amount: 1299 });
  const c = (n: string) => ({ ...base, ship_name: n });
  const { file } = await buildPostExcel([p('P1'), c('C1'), p('P2'), c('C2'), c('C3')], '2026-12-29');
  const x = await (await JSZip.loadAsync(file)).file('xl/worksheets/sheet1.xml')!.async('string');
  const at = (ref: string) => x.match(new RegExp(`<c r="${ref}"[^>]*?(?:/>|>(.*?)</c>)`))?.[1]?.replace(/<[^>]+>/g, '') ?? '';
  const rows = [8, 9, 10, 26, 27].map((r) => [at(`A${r}`), at(`F${r}`), at(`O${r}`), at(`P${r}`)]);
  assert.deepEqual(rows, [['1', 'C1', 'COD', '1799'], ['2', 'C2', 'COD', '1799'], ['3', 'C3', 'COD', '1799'], ['4', 'P1', '', ''], ['5', 'P2', '', '']]);
  assert.ok(!x.includes('1299'));
  for (let r = 11; r <= 25; r++) {
    const row = x.match(new RegExp(`<row r="${r}".*?</row>`))![0];
    assert.equal((row.match(/<c r="[A-Z]+\d+" s="6"\/>/g) ?? []).length, 46, `row ${r}: 46 empty cells with borders`);
    assert.ok(!/<v>|<t/.test(row));
  }
  // only one type: no gap
  const only = await (await JSZip.loadAsync((await buildPostExcel([p('P1'), p('P2')], '2026-12-29')).file)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.ok(only.includes('<row r="8"') && only.includes('<row r="9"') && !only.includes('<row r="13"'));
});
