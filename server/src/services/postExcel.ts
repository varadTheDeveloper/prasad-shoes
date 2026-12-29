// "Post Office Excel": the India Post bulk booking sheet Prasad emails to the post office every day.
// Same sheet as his own file "SP COD 21.12.2026.xlsx": sheet name ArticleDetails, 4 heading lines, the 46 column
// names in row 7 (red = always filled), one parcel per row from row 8. The barcode is the one typed / scanned on the
// Post Office screen (his numbers do not run in order, so the app never guesses them); empty when not typed yet.
import JSZip from 'jszip';
import { COD_FIXED } from '../../../shared/cod';
import { toAsciiDigits } from '../../../shared/parser';
import { checkPincode, pincodePlace } from './pincode';
import { colName, xmlEscape, type Cell } from './xlsx';

/** Always the same in every file (client's video, Dec 2026). */
export const POST_FIXED = {
  title: 'Name of Customer - Prasad Shoes (Speed Post and Speed Post COD)',
  contact: 'Contact Person of  Prasad Shoes -Manjunath Kurade - 9270063067',
  email: 'email to be sent to: spccpune@gmail.com',
  senderName: 'Prasad Shoes',
  senderMobile: 7020861805,
  senderCity: 'PUNE',
  senderState: 'MAHARASHTRA',
  senderPincode: 411002,
  // Box in cm: 343 of his 347 parcels. The rare bigger box he changes in the Excel himself.
  length: 33,
  breadth: 21,
  height: 6,
} as const;

/** [column name exactly as India Post writes it, width in Excel, always filled (red)] */
const COLS: [string, number, boolean][] = [
  ['SERIAL NUMBER', 12, true],
  ['BARCODE NO', 18.1, true],
  ['PHYSICAL WEIGHT', 11, true],
  ['RECEIVER CITY', 19, true],
  ['RECEIVER PINCODE', 11.5, true],
  ['RECEIVER NAME', 37.2, true],
  ['RECEIVER ADD LINE 1', 62, true],
  ['RECEIVER ADD LINE 2', 62, true],
  ['RECEIVER ADD LINE 3', 10.9, false],
  ['ACK', 9.1, true],
  ['SENDER MOBILE NO', 16.1, true],
  ['RECEIVER MOBILE NO', 16.6, true],
  ['PREPAYMENT CODE', 14.4, false],
  ['VALUE OF PREPAYMENT', 9.1, false],
  ['CODR/COD', 9.1, false],
  ['VALUE FOR CODR/COD', 12, false],
  ['INSURANCE TYPE', 8.9, false],
  ['VALUE OF INSURANCE', 11.7, false],
  ['SHAPE OF ARTICLE', 8.9, false],
  ['LENGTH ', 8.9, true],
  ['BREADTH/DIAMETER', 8.9, true],
  ['HEIGHT', 8.1, true],
  ['PRIORITY FLAG', 10.1, false],
  ['DELIVERY INSTRUCTION', 9.9, false],
  ['DELIVERY SLOT', 11, false],
  ['INSTRUCTION RTS', 14.1, false],
  ['SENDER NAME', 15.4, true],
  ['SENDER COMPANY NAME', 10.7, false],
  ['SENDER CITY', 8.9, true],
  ['SENDER STATE/UT', 17, true],
  ['SENDER PINCODE', 9.9, true],
  ['SENDER EMAILID', 8.9, false],
  ['SENDER ALT CONTACT', 11.1, false],
  ['SENDER KYC', 8.9, false],
  ['SENDER TAX', 8.9, false],
  ['RECEIVER COMPANY NAME', 10.7, false],
  ['RECEIVER STATE/UT', 20, true],
  ['RECEIVER EMAILID', 10.7, false],
  ['RECEIVER ALT CONTACT', 11, false],
  ['RECEIVER KYC', 10.3, false],
  ['RECEIVER TAX REF', 10.1, false],
  ['ALT ADDRESS FLAG', 9.6, true],
  ['BULK REFERENCE', 12, false],
  ['SENDER ADD LINE 1', 8.9, true],
  ['SENDER ADD LINE 2', 17, true],
  ['SENDER ADD LINE 3', 8.9, false],
];

export interface PostOrder {
  ship_name: string;
  address: string;
  landmark: string | null;
  district: string | null;
  state: string | null;
  pincode: string;
  mobile1: string;
  payment_type: 'COD' | 'PREPAID';
  amount: number | string | null;
  weight: string | null;
  barcode?: string | null;
}

/** Weight in grams as India Post wants it: "800 g" / "800" -> 800, "1.2 kg" -> 1200, "1 kg 200 g" -> 1200.
 *  null when there is none or it is not clear ("1.2" alone, "2 boxes"): he types it in the Excel. */
export function weightGrams(s: string | null | undefined): number | null {
  const t = toAsciiDigits(s ?? '').toLowerCase().replace(/,/g, '').trim();
  if (!t) return null;
  const m = t.match(/^(?:(\d+(?:\.\d+)?)\s*(?:kgs?|kilos?|किलो|कि\.?ग्रॅ\.?)\.?)?\s*(?:(\d+(?:\.\d+)?)\s*(gms?|grams?|gm|g|ग्रॅम|ग्रॅ\.?)?\.?)?$/);
  if (!m) return null;
  const g = Math.round(Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0));
  return g >= 20 && g <= 35_000 ? g : null; // Speed Post takes parcels up to 35 kg
}

const LINE = 50; // letters per address line; the full address is on the parcel's label

/** One address line: as many whole comma parts as fit, else as many whole words as fit. */
function takeLine(text: string): [string, string] {
  if (text.length <= LINE) return [text, ''];
  const cut = text.slice(0, LINE + 1);
  let at = cut.lastIndexOf(',');
  if (at < LINE / 2) at = cut.lastIndexOf(' ');
  if (at <= 0) at = LINE;
  return [text.slice(0, at).trim(), text.slice(at).replace(/^[\s,]+/, '')];
}

/** Client, 29 Dec 2026: line 1 = the pincode's area, line 2 = the pincode's city, not the customer's address (that is
 *  on the label). Only when the pincode is not in India Post's list: address + landmark in two short lines, never empty. */
export function addressLines(o: Pick<PostOrder, 'address' | 'landmark' | 'pincode'>, city: string): [string, string] {
  const place = pincodePlace(o.pincode, [o.address, o.landmark].filter(Boolean).join(' '));
  if (place) return [place.area, place.city];
  const clean = (s: string | null) =>
    (s ?? '')
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ') // 🏥 and other emoji
      .replace(/\s*[\r\n]+\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/\s*,[\s,]*/g, ', ')
      .replace(/^[\s,.-]+|[\s,-]+$/g, '');
  const [l1, rest] = takeLine([clean(o.address), clean(o.landmark)].filter(Boolean).join(', '));
  const [l2] = takeLine(rest);
  return [l1.replace(/,$/, ''), l2.replace(/,$/, '') || city];
}

/** District as written, else the pincode's. */
export const postCity = (o: Pick<PostOrder, 'district' | 'pincode'>): string =>
  (o.district ?? '').trim() || checkPincode({ pincode: o.pincode } as any).districts[0] || '';

/** Client, 29 Dec 2026: all COD parcels first, the PREPAID ones below them. */
export const codFirst = <T extends { payment_type: string }>(orders: T[]): T[] => [
  ...orders.filter((o) => o.payment_type === 'COD'),
  ...orders.filter((o) => o.payment_type !== 'COD'),
];

/** One parcel = one row of 46 cells. true / false are Excel's TRUE / FALSE. */
export function postRow(o: PostOrder, serial: number): (Cell | boolean)[] {
  const pin = checkPincode({ pincode: o.pincode, address: o.address, landmark: o.landmark, district: o.district, state: o.state } as any);
  const city = postCity(o);
  // The pincode's own spelling ("Maharashtra") unless the customer really wrote another state.
  const state = (pin.found && !pin.mismatch.state && pin.state) || (o.state ?? '').trim();
  const [line1, line2] = addressLines(o, city);
  const cod = o.payment_type === 'COD';
  const v: Record<string, Cell | boolean> = {
    'SERIAL NUMBER': serial,
    'BARCODE NO': o.barcode ?? null,
    'PHYSICAL WEIGHT': weightGrams(o.weight),
    'RECEIVER CITY': city,
    'RECEIVER PINCODE': Number(o.pincode),
    'RECEIVER NAME': o.ship_name.replace(/\s+/g, ' ').trim(),
    'RECEIVER ADD LINE 1': line1,
    'RECEIVER ADD LINE 2': line2,
    ACK: false,
    'SENDER MOBILE NO': POST_FIXED.senderMobile,
    'RECEIVER MOBILE NO': Number(o.mobile1), // 10 digits, never +91
    'CODR/COD': cod ? 'COD' : null,
    'VALUE FOR CODR/COD': cod && o.amount !== null ? Number(o.amount) : null,
    'LENGTH ': POST_FIXED.length,
    'BREADTH/DIAMETER': POST_FIXED.breadth,
    HEIGHT: POST_FIXED.height,
    'SENDER NAME': POST_FIXED.senderName,
    'SENDER CITY': POST_FIXED.senderCity,
    'SENDER STATE/UT': POST_FIXED.senderState,
    'SENDER PINCODE': POST_FIXED.senderPincode,
    'RECEIVER STATE/UT': state,
    'ALT ADDRESS FLAG': false,
    'SENDER ADD LINE 1': POST_FIXED.senderCity,
    'SENDER ADD LINE 2': POST_FIXED.senderState,
  };
  return COLS.map(([h]) => v[h] ?? null);
}

// Styles: 1 title 20, 2 heading 16, 3 date 24 (all bold, centred), 4 red column name, 5 black column name,
// 6 parcel cell (bold 14, border), 7 heading 16 on the left
const font = (sz: number, red = false) => `<font><b/><sz val="${sz}"/><color ${red ? 'rgb="FFFF0000"' : 'theme="1"'}/><name val="Calibri"/><family val="2"/></font>`;
const xf = (f: number, b: number, al = '') =>
  `<xf numFmtId="0" fontId="${f}" fillId="0" borderId="${b}" xfId="0" applyFont="1" applyBorder="1"${al ? ` applyAlignment="1"><alignment ${al}/></xf>` : '/>'}`;
const side = (n: string) => `<${n} style="thin"><color auto="1"/></${n}>`;
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>${font(20)}${font(16)}${font(24)}${font(14, true)}${font(14)}</fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map(side).join('')}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xf(1, 0, 'horizontal="center"')}${xf(2, 0, 'horizontal="center"')}${xf(3, 0, 'horizontal="center"')}${xf(4, 1, 'horizontal="center" vertical="center" wrapText="1"')}${xf(5, 1, 'horizontal="center" vertical="center" wrapText="1"')}${xf(5, 1)}${xf(2, 0)}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function cell(ref: string, v: Cell | boolean, s: number): string {
  if (v === null || v === undefined || v === '') return `<c r="${ref}" s="${s}"/>`; // empty, but with its border
  if (typeof v === 'boolean') return `<c r="${ref}" s="${s}" t="b"><v>${v ? 1 : 0}</v></c>`;
  if (typeof v === 'number') return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
}

/** Empty rows between the last COD and the first PREPAID parcel: after the download he types his website orders there
 *  (client, 29 Dec 2026). Empty cells with the same borders and text style as the parcels. */
export const PREPAID_GAP = 15;

/** The Excel file. day = 'YYYY-MM-DD' (the day it is made, India time). */
export async function buildPostExcel(orders: PostOrder[], day: string): Promise<{ file: Buffer; name: string }> {
  const date = day.split('-').reverse().join('.'); // 21.12.2026
  const sorted = codFirst(orders);
  const cod = sorted.filter((o) => o.payment_type === 'COD').length;
  const gap = cod && cod < sorted.length ? PREPAID_GAP : 0; // only when the sheet has both
  // The serial number runs on over the gap, as in his own files.
  const parcels: (Cell | boolean)[][] = sorted.map((o, i) => postRow(o, i + 1));
  parcels.splice(cod, 0, ...Array.from({ length: gap }, () => COLS.map(() => null)));
  const rows = parcels.map((cells, i) => ({ r: 8 + i, cells }));
  const one = (r: number, ht: number, v: string, s: number) => `<row r="${r}" ht="${ht}" customHeight="1">${cell(`A${r}`, v, s)}</row>`;
  const last = colName(COLS.length - 1); // AT
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A2:${last}${rows.at(-1)?.r ?? 7}"/>
<sheetViews><sheetView workbookViewId="0" zoomScale="80"><pane ySplit="7" topLeftCell="A8" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="B8" sqref="B8"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${COLS.map(([, w], i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${one(2, 25.8, POST_FIXED.title, 1)}${one(3, 21, `Customer ID : ${COD_FIXED.customerId} , Contract ID - ${COD_FIXED.contractId}`, 2)}${one(4, 31.2, `Date : ${date}`, 3)}${one(5, 21, POST_FIXED.contact, 2)}${one(6, 21, POST_FIXED.email, 2)}
<row r="7" ht="90" customHeight="1">${COLS.map(([h, , red], i) => cell(`${colName(i)}7`, h, red ? 4 : 5)).join('')}</row>
${rows.map(({ r, cells }) => `<row r="${r}" ht="18" customHeight="1">${cells.map((v, i) => cell(`${colName(i)}${r}`, v, 6)).join('')}</row>`).join('')}</sheetData>
<mergeCells count="5"><mergeCell ref="A2:P2"/><mergeCell ref="A3:P3"/><mergeCell ref="A4:Q4"/><mergeCell ref="A5:F5"/><mergeCell ref="A6:P6"/></mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="landscape"/>
</worksheet>`;
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PK = 'http://schemas.openxmlformats.org/package/2006';
  const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `${X}<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`,
  );
  zip.file('_rels/.rels', `${X}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file(
    'xl/workbook.xml',
    `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${OD}"><sheets><sheet name="ArticleDetails" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `${X}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${OD}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OD}/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file('xl/worksheets/sheet1.xml', sheet);
  zip.file('xl/styles.xml', STYLES);
  const file = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { file, name: `SP COD ${date}.xlsx` };
}
