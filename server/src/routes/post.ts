// "Post Office Excel" screen (owner only): the India Post booking sheet for the PRINTED orders of a day
// (client, 29 Dec 2026: no label = not posted, so an order not printed yet never gets into the sheet).
//   GET  /api/post/list?from=&to=               -> the parcels saved on those days with barcode and weight, COD first
//                                                  (no dates = the last day with printed orders)
//   PUT  /api/post/item   {id, barcode, grams}  -> saves one parcel's barcode / weight while he types or scans
//   POST /api/post/excel  {orderIds}            -> the .xlsx (barcodes not typed yet stay empty)
//   POST /api/post/email  {orderIds, to, client_request_id} -> the same file to OWNER_EMAIL or POST_OFFICE_EMAIL
// Nothing here marks orders printed.
import { Router } from 'express';
import { z } from 'zod';
import { pool, q, tx } from '../db';
import { env } from '../env';
import { HttpError, h, notFound } from '../errors';
import { requireAdmin } from '../middleware/auth';
import { audit } from '../services/audit';
import { mailReady, postOfficeReady, sendToOwner, sendToPostOffice } from '../services/mailer';
import { buildPostExcel, codFirst, postCity, weightGrams, type PostOrder } from '../services/postExcel';
import { cleanBarcode, type PostItem, type PostList } from '../../../shared/barcode';
import { COD_FIXED, isIsoDate } from '../../../shared/cod';

const r = Router();
r.use(requireAdmin);

const idList = z.array(z.number().int().positive()).min(1, 'Select at least one order').max(5000);
const istDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

type Row = PostOrder & { id: number };
const COLS = 'id, ship_name, address, landmark, district, state, pincode, mobile1, payment_type, amount, weight, barcode';
/** The orders in the order picked. One that is gone is an error: a parcel left out would travel without booking details. */
async function load(orderIds: number[]): Promise<Row[]> {
  const ids = [...new Set(orderIds)];
  const { rows } = await q(
    `SELECT ${COLS}, is_printed FROM orders WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
    [ids],
  );
  const byId = new Map(rows.map((o) => [o.id, o]));
  const missing = ids.filter((id) => !byId.has(id)).length;
  if (missing) throw new HttpError(400, 'VALIDATION', `${missing} of the selected orders no longer exist. Refresh the list and try again.`);
  const open = rows.filter((o) => !o.is_printed).length;
  if (open) throw new HttpError(400, 'VALIDATION', `${open} of these orders are not printed yet. Print their labels first.`);
  return ids.map((id) => byId.get(id)) as Row[];
}

const toItem = (o: Row): PostItem => ({
  id: o.id,
  ship_name: o.ship_name,
  city: postCity(o),
  pincode: o.pincode,
  payment_type: o.payment_type,
  amount: o.payment_type === 'COD' && o.amount !== null ? Number(o.amount) : null,
  barcode: o.barcode ?? null,
  grams: weightGrams(o.weight),
});

const isoDay = z.string().refine(isIsoDate, 'Pick a date');
const MAX_PARCELS = 1000; // one screen; a wrong date range should not load years of orders
r.get(
  '/list',
  h(async (req, res) => {
    let { from, to } = z.object({ from: isoDay.optional(), to: isoDay.optional() }).parse(req.query);
    const picked = !!from && !!to;
    if (!from || !to) {
      const last = (
        await q(`SELECT to_char(coalesce(max(created_at) FILTER (WHERE is_printed), max(created_at)), 'YYYY-MM-DD') AS day FROM orders WHERE deleted_at IS NULL`)
      ).rows[0].day as string | null;
      from = to = last ?? istDate();
    }
    const { rows } = await q(
      `SELECT ${COLS} FROM orders WHERE deleted_at IS NULL AND is_printed AND created_at >= $1::date AND created_at < ($2::date + 1)
        ORDER BY id DESC LIMIT ${MAX_PARCELS + 1}`,
      [from, to],
    );
    if (rows.length > MAX_PARCELS) throw new HttpError(400, 'VALIDATION', `More than ${MAX_PARCELS} orders in these dates. Pick fewer days.`);
    const orders = codFirst(rows as Row[]);
    const waiting = await q(
      `SELECT count(*) FILTER (WHERE payment_type = 'COD')::int AS cod, count(*) FILTER (WHERE payment_type <> 'COD')::int AS prepaid
         FROM orders WHERE deleted_at IS NULL AND NOT is_printed AND created_at >= $1::date AND ($2::date IS NULL OR created_at < ($2::date + 1))`,
      [from, picked ? to : null],
    );
    const ids = orders.map((o) => o.id);
    // Were some of them already emailed to the post office? (order ids only – no customer details in the log)
    const sent = await q(
      `SELECT max(created_at) AS at, count(DISTINCT x.id)::int AS n
         FROM audit_logs a, LATERAL (SELECT value::int AS id FROM jsonb_array_elements_text(a.new_data->'ids')) x
        WHERE a.action = 'POST_OFFICE_EMAIL' AND x.id = ANY($1::int[])`,
      [ids],
    );
    const out: PostList = {
      from,
      to,
      items: orders.map(toItem),
      notPrinted: { COD: waiting.rows[0].cod, PREPAID: waiting.rows[0].prepaid },
      ownerEmail: mailReady() ? env.mail.ownerEmails.join(', ') : '',
      postEmail: postOfficeReady() ? env.mail.postEmails.join(', ') : '',
      sentAt: sent.rows[0].at,
      sentCount: sent.rows[0].n,
    };
    res.json(out);
  }),
);

const itemBody = z.object({
  id: z.number().int().positive(),
  barcode: z.string().max(40).nullable(),
  grams: z.number().int('Weight in whole grams').min(20, 'Weight is at least 20 g').max(35_000, 'Weight is at most 35 kg').nullable(),
});
r.put(
  '/item',
  h(async (req, res) => {
    const b = itemBody.parse(req.body);
    const barcode = b.barcode?.trim() ? cleanBarcode(b.barcode) : null;
    if (b.barcode?.trim() && !barcode) {
      throw new HttpError(400, 'VALIDATION', 'Barcode must be like EY585201264IN', { fields: { barcode: 'Barcode must be like EY585201264IN' } });
    }
    const saved = await tx(async (c) => {
      const cur = (await c.query(`SELECT barcode, weight FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [b.id])).rows[0];
      if (!cur) throw notFound('Order not found');
      // The weight text also prints on the label ("800 g"): only changed when the number really changed.
      const weight = weightGrams(cur.weight) === b.grams ? cur.weight : b.grams === null ? null : `${b.grams} g`;
      if (cur.barcode === barcode && cur.weight === weight) return { barcode, grams: b.grams };
      if (barcode) {
        const other = (await c.query(`SELECT id, ship_name FROM orders WHERE barcode = $1 AND id <> $2`, [barcode, b.id])).rows[0];
        if (other) {
          const m = `Already used for ${other.ship_name} (order ${other.id})`;
          throw new HttpError(409, 'VALIDATION', m, { fields: { barcode: m } });
        }
      }
      await c.query(`UPDATE orders SET barcode = $2, weight = $3, updated_at = now() WHERE id = $1`, [b.id, barcode, weight]);
      await audit(c, req.user.id, 'POST_DETAILS', 'orders', b.id, { barcode: cur.barcode, weight: cur.weight }, { barcode, weight });
      return { barcode, grams: b.grams };
    }).catch((e) => {
      // Two devices saving the same barcode at the same moment: the database lets only the first one in.
      if (e?.code === '23505') throw new HttpError(409, 'VALIDATION', 'Already used for another order', { fields: { barcode: 'Already used for another order' } });
      throw e;
    });
    res.json(saved);
  }),
);

r.post(
  '/excel',
  h(async (req, res) => {
    const { orderIds } = z.object({ orderIds: idList }).parse(req.body);
    const orders = await load(orderIds);
    const { file, name } = await buildPostExcel(orders, istDate());
    await tx((c) => audit(c, req.user.id, 'POST_EXCEL', 'orders', null, null, { orders: orders.length, file: name }));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-File-Name', name);
    res.setHeader('Cache-Control', 'no-store');
    res.end(file);
  }),
);

// Same safety as "Send to Owner": the app never sends an address, one send at a time per user, the same request id
// never sends twice, 10 per hour. The post office only ever gets a complete sheet: every barcode and weight filled.
const EMAILS_PER_HOUR = 10;
const emailBody = z.object({ orderIds: idList, to: z.enum(['owner', 'post']), client_request_id: z.uuid('Missing request id') });
r.post(
  '/email',
  h(async (req, res) => {
    const { orderIds, to, client_request_id } = emailBody.parse(req.body);
    const u = req.user;
    const action = to === 'post' ? 'POST_OFFICE_EMAIL' : 'POST_OWNER_EMAIL';
    if (!mailReady()) throw new HttpError(503, 'EMAIL_NOT_SET_UP', 'Email is not set up on the server yet.');
    if (to === 'post' && !postOfficeReady()) throw new HttpError(503, 'EMAIL_NOT_SET_UP', 'The post office email is not set up on the server yet.');
    const c = await pool.connect();
    const lockKey = `post-email:${u.id}`;
    const locked = (await c.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [lockKey])).rows[0].ok as boolean;
    if (!locked) {
      c.release();
      throw new HttpError(409, 'BUSY', 'Already sending – please wait.');
    }
    try {
      const done = await c.query(
        `SELECT new_data FROM audit_logs WHERE action = $1 AND user_id = $2 AND new_data->>'request_id' = $3 LIMIT 1`,
        [action, u.id, client_request_id],
      );
      if (done.rowCount) {
        const d = done.rows[0].new_data;
        return res.json({ sent: true, to: d.to, orders: d.ids.length, fileName: d.file, repeated: true });
      }
      const recent = await c.query(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = ANY($1) AND user_id = $2 AND created_at > now() - interval '1 hour'`,
        [['POST_OFFICE_EMAIL', 'POST_OWNER_EMAIL'], u.id],
      );
      if (recent.rows[0].n >= EMAILS_PER_HOUR) {
        throw new HttpError(429, 'RATE_LIMITED', `At most ${EMAILS_PER_HOUR} emails per hour. Please try again later.`);
      }
      const orders = await load(orderIds);
      if (to === 'post') {
        const open = orders.filter((o) => !o.barcode || weightGrams(o.weight) === null).length;
        if (open) throw new HttpError(400, 'VALIDATION', `${open} parcels have no barcode or weight yet. Fill them first.`);
      }
      const day = istDate();
      const { file, name } = await buildPostExcel(orders, day);
      const cod = orders.filter((o) => o.payment_type === 'COD').length;
      const dmy = day.split('-').reverse().join('/');
      const mail = {
        // The subject he has always used, so the post office recognises it.
        subject: `PRASAD SHOES, Customer ID : ${COD_FIXED.customerId} , Contract ID - ${COD_FIXED.contractId} EXCEL FILE DATED ${dmy}`,
        text: [
          'Hello,',
          '',
          'Please find attached the booking Excel sheet.',
          '',
          `* Date: ${dmy}`,
          `* Parcels: ${orders.length} (COD ${cod}, Prepaid ${orders.length - cod})`,
          '',
          'Regards,',
          'Prasad Shoes',
        ].join('\n'),
        fileName: name,
        file,
        idempotencyKey: `post-${client_request_id}`,
      };
      let sent: { to: string };
      try {
        sent = await (to === 'post' ? sendToPostOffice : sendToOwner)(mail);
      } catch (e) {
        const err = e as { code?: string; responseCode?: number; message?: string };
        console.error(`[post-email] Resend failed: ${err.responseCode ?? ''} ${err.code ?? ''} ${String(err.message ?? '').slice(0, 200)}`);
        throw new HttpError(502, 'EMAIL_FAILED', 'Unable to send email. Please try again.');
      }
      await audit(c, u.id, action, 'orders', null, null, { request_id: client_request_id, to: sent.to, ids: orders.map((o) => o.id), file: name });
      res.json({ sent: true, to: sent.to, orders: orders.length, fileName: name });
    } finally {
      await c.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => {});
      c.release();
    }
  }),
);

export default r;
