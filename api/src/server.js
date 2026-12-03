<<<<<<< HEAD
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from './db.js';

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) { console.error('JWT_SECRET wajib diisi, minimal 24 karakter'); process.exit(1); }

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()) : '*' }));
app.use(express.json({ limit: '100kb' }));

const wrap = f => (req, res, next) => f(req, res).catch(next);
const STATUSES = ['antrian', 'proses', 'siap', 'diambil'];

// ---- auth ----
const auth = (...roles) => (req, res, next) => {
  try {
    const t = (req.headers.authorization || '').replace(/^Bearer /, '');
    req.user = jwt.verify(t, SECRET);
    if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Akses ditolak' });
    next();
  } catch { res.status(401).json({ error: 'Login diperlukan' }); }
};

// simple rate limit untuk login (per IP, 10x / 15 menit)
const tries = new Map();
function limited(ip) {
  const now = Date.now(), r = (tries.get(ip) || []).filter(t => now - t < 15 * 60e3);
  r.push(now); tries.set(ip, r); return r.length > 10;
}

app.get('/health', wrap(async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); }));

app.post('/auth/login', wrap(async (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: 'Terlalu banyak percobaan, coba lagi nanti' });
  const { username, password } = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const { rows: [u] } = await pool.query('SELECT * FROM users WHERE username=$1 AND active', [username]);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) return res.status(401).json({ error: 'Username atau password salah' });
  const token = jwt.sign({ sub: u.id, name: u.name, role: u.role }, SECRET, { expiresIn: '12h' });
  res.json({ token, user: { id: u.id, name: u.name, role: u.role } });
}));

app.use(auth());

// ---- master data ----
const SvcIn = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(200).nullable().optional(),
  category: z.enum(['kiloan', 'satuan', 'express']),
  unit: z.enum(['kg', 'pcs']),
  price: z.number().int().min(0).max(10000000),
  est_hours: z.number().int().min(1).max(720),
  active: z.boolean().optional(),
});
app.get('/services', wrap(async (req, res) => {
  const all = req.query.all === '1';
  res.json((await pool.query(`SELECT id,name,description,category,unit,price,est_hours,active FROM services ${all ? '' : 'WHERE active '}ORDER BY id`)).rows);
}));
app.post('/services', auth('owner'), wrap(async (req, res) => {
  const b = SvcIn.parse(req.body);
  const { rows: [s] } = await pool.query(
    'INSERT INTO services(name,description,category,unit,price,est_hours,active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
    [b.name, b.description ?? null, b.category, b.unit, b.price, b.est_hours, b.active ?? true]
  );
  res.status(201).json(s);
}));
app.patch('/services/:id', auth('owner'), wrap(async (req, res) => {
  const b = SvcIn.partial().parse(req.body);
  const fields = Object.entries(b).filter(([, v]) => v !== undefined);
  if (!fields.length) return res.status(400).json({ error: 'Tidak ada data yang diubah' });
  const sets = fields.map(([k], i) => `${k}=$${i + 2}`).join(', ');
  const { rows: [s] } = await pool.query(`UPDATE services SET ${sets} WHERE id=$1 RETURNING *`, [Number(req.params.id), ...fields.map(([, v]) => v)]);
  s ? res.json(s) : res.status(404).json({ error: 'Layanan tidak ditemukan' });
}));
app.get('/aromas', wrap(async (_req, res) => res.json((await pool.query('SELECT id,name FROM aromas WHERE active ORDER BY id')).rows)));

app.get('/customers', wrap(async (req, res) => {
  const q = `%${String(req.query.q || '').replace(/[%_]/g, '')}%`;
  res.json((await pool.query('SELECT id,name,phone,address,member_tier FROM customers WHERE name ILIKE $1 OR phone LIKE $1 ORDER BY name LIMIT 20', [q])).rows);
}));
app.post('/customers', wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2), phone: z.string().regex(/^[0-9+ -]{10,16}$/, 'Nomor HP tidak valid'), address: z.string().max(200).optional() }).parse(req.body);
  const { rows: [c] } = await pool.query('INSERT INTO customers(name,phone,address) VALUES ($1,$2,$3) RETURNING *', [b.name, b.phone, b.address ?? null]);
  res.status(201).json(c);
}));

// ---- orders ----
const ORDER_SQL = `
  SELECT o.id, o.order_no, o.status, o.is_draft, o.note, o.subtotal, o.discount_pct, o.total,
         o.payment_method, o.paid_amount, o.paid_at, (o.paid_at IS NOT NULL) AS paid,
         GREATEST(o.paid_amount - o.total, 0) AS change_amount,
         o.est_ready_at, o.shelf_code, o.created_at, o.picked_up_at, o.fulfillment, o.delivery_address, o.garment_count,
         c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone, a.name AS aroma, u.name AS cashier,
         COALESCE((SELECT json_agg(json_build_object('name',i.service_name,'qty',i.qty,'unit',i.unit,'unit_price',i.unit_price,'line_total',i.line_total,'category',(SELECT sv.category FROM services sv WHERE sv.id=i.service_id)) ORDER BY i.id)
                   FROM order_items i WHERE i.order_id=o.id), '[]') AS items
  FROM orders o JOIN customers c ON c.id=o.customer_id
  LEFT JOIN aromas a ON a.id=o.aroma_id LEFT JOIN users u ON u.id=o.cashier_id`;

const OrderIn = z.object({
  customer_id: z.number().int(), aroma_id: z.number().int().optional(), note: z.string().max(300).optional(),
  discount_pct: z.number().int().min(0).max(100).default(0),
  payment_method: z.enum(['tunai', 'qris', 'transfer', 'nanti']),
  paid_amount: z.number().int().min(0).default(0), is_draft: z.boolean().default(false),
  fulfillment: z.enum(['ambil', 'antar']).default('ambil'), delivery_address: z.string().trim().max(200).optional(),
  garment_count: z.number().int().min(1).max(999).optional(),
  items: z.array(z.object({ service_id: z.number().int(), qty: z.number().positive().max(999) })).min(1).max(30),
});

app.post('/orders', wrap(async (req, res) => {
  const b = OrderIn.parse(req.body);
  if (b.fulfillment === 'antar' && (b.delivery_address || '').length < 5) return res.status(400).json({ error: 'Alamat pengantaran wajib diisi (minimal 5 karakter)' });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const ids = [...new Set(b.items.map(i => i.service_id))];
    const { rows: svcs } = await c.query('SELECT * FROM services WHERE active AND id = ANY($1)', [ids]);
    if (svcs.length !== ids.length) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Ada layanan yang tidak ditemukan atau nonaktif' }); }
    const by = Object.fromEntries(svcs.map(s => [s.id, s]));
    const lines = b.items.map(i => ({ ...i, s: by[i.service_id], amt: Math.round(i.qty * by[i.service_id].price) }));
    for (const l of lines) if (l.s.unit === 'pcs' && !Number.isInteger(l.qty)) { await c.query('ROLLBACK'); return res.status(400).json({ error: `${l.s.name} harus bilangan bulat (pcs)` }); }
    const subtotal = lines.reduce((a, l) => a + l.amt, 0);
    const total = Math.round(subtotal * (100 - b.discount_pct) / 100);
    const pay = b.is_draft || b.payment_method === 'nanti' ? { amt: 0, paid: false }
      : b.payment_method === 'tunai' ? { amt: b.paid_amount, paid: true } : { amt: total, paid: true };
    if (pay.paid && pay.amt < total) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Uang diterima kurang dari total tagihan' }); }
    const est = Math.max(...lines.map(l => l.s.est_hours));
    const { rows: [o] } = await c.query(
      `INSERT INTO orders(customer_id,cashier_id,aroma_id,note,subtotal,discount_pct,total,is_draft,payment_method,paid_amount,paid_at,est_ready_at,fulfillment,delivery_address,garment_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $11 THEN now() END, now() + make_interval(hours => $12),$13,$14,$15) RETURNING id`,
      [b.customer_id, req.user.sub, b.aroma_id ?? null, b.note ?? null, subtotal, b.discount_pct, total, b.is_draft, b.payment_method, pay.amt, pay.paid, est,
       b.fulfillment, b.fulfillment === 'antar' ? b.delivery_address : null, b.garment_count ?? null]);
    for (const l of lines)
      await c.query('INSERT INTO order_items(order_id,service_id,service_name,unit,qty,unit_price) VALUES ($1,$2,$3,$4,$5,$6)', [o.id, l.service_id, l.s.name, l.s.unit, l.qty, l.s.price]);
    await c.query('COMMIT');
    res.status(201).json((await pool.query(ORDER_SQL + ' WHERE o.id=$1', [o.id])).rows[0]);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

app.get('/orders', wrap(async (req, res) => {
  const q = z.object({
    status: z.enum(STATUSES).optional(), paid: z.enum(['true', 'false']).optional(), q: z.string().optional(),
    from: z.string().date().optional(), to: z.string().date().optional(),
    drafts: z.enum(['true']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
  }).parse(req.query);
  const w = [q.drafts ? 'o.is_draft' : 'NOT o.is_draft'], p = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replace('?', '$' + p.length)); };
  if (q.status) add('o.status = ?', q.status);
  if (q.paid) w.push(q.paid === 'true' ? 'o.paid_at IS NOT NULL' : 'o.paid_at IS NULL');
  if (q.q) { p.push(`%${q.q.replace(/[%_]/g, '')}%`); w.push(`(o.order_no ILIKE $${p.length} OR c.name ILIKE $${p.length} OR c.phone LIKE $${p.length})`); }
  if (q.from) add("o.created_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Jakarta'", q.from);
  if (q.to) add("o.created_at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'", q.to);
  p.push(q.limit, q.offset);
  res.json((await pool.query(`${ORDER_SQL} WHERE ${w.join(' AND ')} ORDER BY o.created_at DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p)).rows);
}));

app.get('/orders/:id', wrap(async (req, res) => {
  const { rows: [o] } = await pool.query(ORDER_SQL + ' WHERE o.id=$1 OR o.order_no=$2', [Number(req.params.id) || 0, req.params.id]);
  o ? res.json(o) : res.status(404).json({ error: 'Pesanan tidak ditemukan' });
}));

app.post('/orders/:id/wa', wrap(async (req, res) => {
  const token = process.env.FONNTE_TOKEN;
  if (!token) return res.status(400).json({ error: 'FONNTE_TOKEN belum diisi di server Vercel' });
  const { rows: [o] } = await pool.query(ORDER_SQL + ' WHERE o.id=$1', [Number(req.params.id) || 0]);
  if (!o) return res.status(404).json({ error: 'Pesanan tidak ditemukan' });
  if (!o.customer_phone) return res.status(400).json({ error: 'Nomor HP pelanggan kosong' });
  const rp = n => 'Rp ' + Math.round(n).toLocaleString('id-ID');
  const st = { antrian: 'Antrian', proses: 'Sedang Diproses', siap: o.fulfillment === 'antar' ? 'Siap Diantar' : 'Siap Diambil', diambil: o.fulfillment === 'antar' ? 'Sudah Diantar' : 'Sudah Diambil' }[o.status] || o.status;
  const items = (o.items || []).map(i => `- ${i.name} (${Number(i.qty)} ${i.unit}) = ${rp(i.line_total)}`).join('\n');
  const msg = [
    `*DREAMY LAUNDRY*`,
    `Nota: *#${o.order_no}*`,
    `Pelanggan: ${o.customer_name}`,
    `Status: *${st}*`,
    ``,
    `*Rincian Layanan:*`,
    items,
    ``,
    `Total: *${rp(o.total)}* (${o.paid ? 'LUNAS' : 'BELUM LUNAS'})`,
    o.garment_count ? `Jumlah pakaian: ${o.garment_count} potong` : '',
    `Pengambilan: ${o.fulfillment === 'antar' ? 'Delivery - ' + o.delivery_address : 'Ambil Sendiri'}`,
    o.note ? `Catatan: ${o.note}` : '',
    ``,
    `Terima kasih telah mempercayakan cucian Anda kepada Dreamy Laundry!`
  ].filter(Boolean).join('\n');
  const fr = await fetch('https://api.fonnte.com/send', {
    method: 'POST',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: o.customer_phone, message: msg, countryCode: '62' })
  });
  const fd = await fr.json().catch(() => ({}));
  if (!fr.ok || fd.status === false) return res.status(502).json({ error: fd.reason || fd.detail || 'Gagal mengirim pesan WhatsApp via Fonnte' });
  res.json({ ok: true, target: o.customer_phone });
}));

app.patch('/orders/:id', wrap(async (req, res) => {
  const b = z.object({
    note: z.string().max(300).nullable().optional(),
    garment_count: z.number().int().min(1).max(999).nullable().optional(),
    fulfillment: z.enum(['ambil', 'antar']).optional(),
    delivery_address: z.string().trim().max(200).nullable().optional(),
    discount_pct: z.number().int().min(0).max(100).optional(),
    payment_method: z.enum(['tunai', 'qris']).optional(),
    paid_amount: z.number().int().min(0).optional(),
    mark_paid: z.boolean().optional(),
  }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 AND NOT is_draft FOR UPDATE', [Number(req.params.id)]);
    if (!o) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Pesanan tidak ditemukan' }); }
    const ful = b.fulfillment ?? o.fulfillment;
    const addr = ful === 'antar' ? (b.delivery_address !== undefined ? b.delivery_address : o.delivery_address) : null;
    if (ful === 'antar' && (!addr || addr.trim().length < 5)) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Alamat pengantaran minimal 5 karakter' }); }
    const disc = b.discount_pct ?? o.discount_pct;
    const total = Math.round(o.subtotal * (100 - disc) / 100);
    let pm = b.payment_method ?? o.payment_method;
    let paidAmt = o.paid_amount;
    let paidAt = o.paid_at;
    if (b.mark_paid && !o.paid_at) {
      pm = b.payment_method || 'tunai';
      paidAmt = pm === 'tunai' ? (b.paid_amount ?? total) : total;
      if (paidAmt < total) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Uang diterima kurang dari total tagihan' }); }
      paidAt = new Date();
    } else if (o.paid_at && paidAmt < total) {
      paidAmt = total;
    }
    await c.query(
      `UPDATE orders SET note=$2, garment_count=$3, fulfillment=$4, delivery_address=$5, discount_pct=$6, total=$7, payment_method=$8, paid_amount=$9, paid_at=$10 WHERE id=$1`,
      [o.id, b.note !== undefined ? b.note : o.note, b.garment_count !== undefined ? b.garment_count : o.garment_count, ful, addr, disc, total, pm, paidAmt, paidAt]
    );
    await c.query('COMMIT');
    res.json((await pool.query(ORDER_SQL + ' WHERE o.id=$1', [o.id])).rows[0]);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

// Maju satu tahap. Dari "siap" -> "diambil" untuk pesanan belum lunas wajib kirim payment.
app.patch('/orders/:id/status', wrap(async (req, res) => {
  const b = z.object({
    status: z.enum(STATUSES), shelf_code: z.string().max(20).optional(),
    garment_count: z.number().int().min(1).max(999).optional(),
    payment: z.object({ method: z.enum(['tunai', 'qris', 'transfer']), paid_amount: z.number().int().min(0) }).optional(),
  }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.user_id', $1, true)", [String(req.user.sub)]);
    const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 AND NOT is_draft FOR UPDATE', [req.params.id]);
    if (!o) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Pesanan tidak ditemukan' }); }
    if (STATUSES.indexOf(b.status) !== STATUSES.indexOf(o.status) + 1) { await c.query('ROLLBACK'); return res.status(409).json({ error: `Status harus maju satu tahap dari "${o.status}"` }); }
    if (b.status === 'proses' && !b.garment_count && !o.garment_count) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Isi jumlah pakaian sebelum mulai proses' }); }
    if (b.payment && !o.paid_at) {
      const amt = b.payment.method === 'tunai' ? b.payment.paid_amount : o.total;
      if (amt < o.total) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Uang diterima kurang dari total tagihan' }); }
      await c.query('UPDATE orders SET payment_method=$2, paid_amount=$3, paid_at=now() WHERE id=$1', [o.id, b.payment.method, amt]);
    }
    await c.query('UPDATE orders SET status=$2, shelf_code=COALESCE($3, shelf_code), garment_count=COALESCE($4, garment_count) WHERE id=$1', [o.id, b.status, b.shelf_code ?? null, b.garment_count ?? null]);
    await c.query('COMMIT');
    res.json((await pool.query(ORDER_SQL + ' WHERE o.id=$1', [o.id])).rows[0]);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

app.get('/stats/summary', auth('owner', 'kasir'), wrap(async (_req, res) => {
  const { rows: [r] } = await pool.query(`
    SELECT count(*)::int AS nota,
           count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS lunas,
           COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL),0)::int AS pendapatan,
           COALESCE(sum(total) FILTER (WHERE paid_at IS NULL),0)::int AS piutang,
           count(*) FILTER (WHERE paid_at IS NULL)::int AS piutang_nota,
           count(*) FILTER (WHERE status='antrian')::int AS antrian, count(*) FILTER (WHERE status='proses')::int AS proses,
           count(*) FILTER (WHERE status='siap')::int AS siap, count(*) FILTER (WHERE status='diambil')::int AS diambil
    FROM orders WHERE NOT is_draft`);
  res.json(r);
}));

app.get('/stats/dashboard', auth('owner'), wrap(async (req, res) => {
  const { from, to } = z.object({
    from: z.string().date().optional(),
    to: z.string().date().optional(),
  }).parse(req.query);
  const [ov, td, pr, dl, ts, bp, rc] = await Promise.all([
    pool.query(`
      SELECT COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL),0)::int AS total_pendapatan,
             COALESCE(sum(total) FILTER (WHERE paid_at IS NULL),0)::int AS piutang,
             count(*) FILTER (WHERE paid_at IS NULL)::int AS piutang_nota,
             count(*) FILTER (WHERE status='antrian')::int AS antrian,
             count(*) FILTER (WHERE status='proses')::int AS proses,
             count(*) FILTER (WHERE status='siap')::int AS siap
      FROM orders WHERE NOT is_draft`),
    pool.query(`
      SELECT count(*)::int AS nota,
             count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS lunas,
             COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL),0)::int AS pendapatan
      FROM orders WHERE NOT is_draft
        AND created_at >= (now() AT TIME ZONE 'Asia/Jakarta')::date::timestamp AT TIME ZONE 'Asia/Jakarta'`),
    pool.query(`
      SELECT count(*)::int AS nota,
             count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS lunas,
             COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL),0)::int AS pendapatan,
             COALESCE(sum(total) FILTER (WHERE paid_at IS NULL),0)::int AS piutang
      FROM orders WHERE NOT is_draft
        AND ($1::date IS NULL OR created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta')
        AND ($2::date IS NULL OR created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')`, [from ?? null, to ?? null]),
    pool.query(`
      WITH bounds AS (
        SELECT COALESCE($1::date, ((now() AT TIME ZONE 'Asia/Jakarta')::date - 6)) AS d1,
               COALESCE($2::date, (now() AT TIME ZONE 'Asia/Jakarta')::date) AS d2
      )
      SELECT to_char(gs.d, 'YYYY-MM-DD') AS day,
             count(o.id)::int AS nota,
             COALESCE(sum(o.total) FILTER (WHERE o.paid_at IS NOT NULL),0)::int AS pendapatan,
             COALESCE(sum(o.total) FILTER (WHERE o.paid_at IS NULL),0)::int AS piutang
      FROM bounds b
      CROSS JOIN LATERAL generate_series(b.d1, LEAST(b.d2, b.d1 + 90), interval '1 day') AS gs(d)
      LEFT JOIN orders o ON NOT o.is_draft
        AND (o.created_at AT TIME ZONE 'Asia/Jakarta')::date = gs.d::date
      GROUP BY gs.d ORDER BY gs.d`, [from ?? null, to ?? null]),
    pool.query(`
      SELECT i.service_name AS name, i.unit,
             count(DISTINCT o.id)::int AS orders,
             sum(i.qty)::float AS qty,
             COALESCE(sum(i.line_total),0)::int AS total
      FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE NOT o.is_draft
        AND ($1::date IS NULL OR o.created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta')
        AND ($2::date IS NULL OR o.created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
      GROUP BY i.service_name, i.unit ORDER BY total DESC LIMIT 6`, [from ?? null, to ?? null]),
    pool.query(`
      SELECT CASE WHEN paid_at IS NULL THEN 'nanti' ELSE payment_method::text END AS method,
             count(*)::int AS count,
             COALESCE(sum(total),0)::int AS total
      FROM orders WHERE NOT is_draft
        AND ($1::date IS NULL OR created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta')
        AND ($2::date IS NULL OR created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
      GROUP BY 1 ORDER BY total DESC`, [from ?? null, to ?? null]),
    pool.query(`
      SELECT o.id, o.order_no, o.status, o.fulfillment, o.delivery_address,
             c.name AS customer_name, c.phone AS customer_phone, o.total, o.created_at
      FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE NOT o.is_draft AND o.paid_at IS NULL
      ORDER BY o.created_at ASC LIMIT 20`)
  ]);
  res.json({
    overall: ov.rows[0],
    today: td.rows[0],
    period: pr.rows[0],
    daily: dl.rows,
    top_services: ts.rows,
    by_payment: bp.rows,
    receivables: rc.rows
  });
}));

app.use((e, _req, res, _next) => {
  if (e.name === 'ZodError') return res.status(400).json({ error: 'Input tidak valid', detail: e.issues.map(i => `${i.path.join('.')}: ${i.message}`) });
  if (e.code === '23505') return res.status(409).json({ error: 'Data sudah ada (nomor HP duplikat?)' });
  if (e.code === '23503') return res.status(400).json({ error: 'Referensi data tidak valid' });
  if (e.code === 'P0001') return res.status(409).json({ error: e.message });
  console.error(e); res.status(500).json({ error: 'Terjadi kesalahan server' });
});

if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => console.log('API siap di port', port));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => pool.end().then(() => process.exit(0))));
}

export default app;
=======
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from './db.js';

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) { console.error('JWT_SECRET wajib diisi, minimal 24 karakter'); process.exit(1); }

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()) : '*' }));
app.use(express.json({ limit: '100kb' }));

const wrap = f => (req, res, next) => f(req, res).catch(next);
const STATUSES = ['antrian', 'proses', 'siap', 'diambil'];

// ---- auth ----
const auth = (...roles) => (req, res, next) => {
  try {
    const t = (req.headers.authorization || '').replace(/^Bearer /, '');
    req.user = jwt.verify(t, SECRET);
    if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Akses ditolak' });
    next();
  } catch { res.status(401).json({ error: 'Login diperlukan' }); }
};

// simple rate limit untuk login (per IP, 10x / 15 menit)
const tries = new Map();
function limited(ip) {
  const now = Date.now(), r = (tries.get(ip) || []).filter(t => now - t < 15 * 60e3);
  r.push(now); tries.set(ip, r); return r.length > 10;
}

app.get('/health', wrap(async (_req, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); }));

app.post('/auth/login', wrap(async (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: 'Terlalu banyak percobaan, coba lagi nanti' });
  const { username, password } = z.object({ username: z.string(), password: z.string() }).parse(req.body);
  const { rows: [u] } = await pool.query('SELECT * FROM users WHERE username=$1 AND active', [username]);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) return res.status(401).json({ error: 'Username atau password salah' });
  const token = jwt.sign({ sub: u.id, name: u.name, role: u.role }, SECRET, { expiresIn: '12h' });
  res.json({ token, user: { id: u.id, name: u.name, role: u.role } });
}));

app.use(auth());

// ---- master data ----
app.get('/services', wrap(async (req, res) => {
  const showAll = req.query.all === '1' && req.user.role === 'owner';
  const sql = showAll
    ? 'SELECT id,name,description,category,unit,price,est_hours,active FROM services ORDER BY active DESC, id ASC'
    : 'SELECT id,name,description,category,unit,price,est_hours FROM services WHERE active ORDER BY id';
  res.json((await pool.query(sql)).rows);
}));

const ServiceIn = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(200).optional().nullable(),
  category: z.enum(['kiloan', 'satuan', 'express']),
  unit: z.enum(['kg', 'pcs']),
  price: z.number().int().min(0).max(100000000),
  est_hours: z.number().int().min(1).max(720).default(48),
  active: z.boolean().default(true),
});

app.post('/services', auth('owner'), wrap(async (req, res) => {
  const b = ServiceIn.parse(req.body);
  const { rows: [s] } = await pool.query(
    `INSERT INTO services(name,description,category,unit,price,est_hours,active)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id,name,description,category,unit,price,est_hours,active`,
    [b.name, b.description || null, b.category, b.unit, b.price, b.est_hours, b.active]
  );
  res.status(201).json(s);
}));

app.patch('/services/:id', auth('owner'), wrap(async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const b = ServiceIn.partial().refine(v => Object.keys(v).length > 0, 'Tidak ada data yang diubah').parse(req.body);
  const fields = [], vals = [];
  for (const [k, v] of Object.entries(b)) {
    vals.push(k === 'description' ? (v || null) : v);
    fields.push(`${k}=$${vals.length}`);
  }
  vals.push(id);
  const { rows: [s] } = await pool.query(
    `UPDATE services SET ${fields.join(', ')} WHERE id=$${vals.length}
     RETURNING id,name,description,category,unit,price,est_hours,active`,
    vals
  );
  s ? res.json(s) : res.status(404).json({ error: 'Layanan tidak ditemukan' });
}));

app.get('/aromas', wrap(async (_req, res) => res.json((await pool.query('SELECT id,name FROM aromas WHERE active ORDER BY id')).rows)));

app.get('/customers', wrap(async (req, res) => {
  const q = `%${String(req.query.q || '').replace(/[%_]/g, '')}%`;
  res.json((await pool.query('SELECT id,name,phone,address,member_tier FROM customers WHERE name ILIKE $1 OR phone LIKE $1 ORDER BY name LIMIT 20', [q])).rows);
}));
app.post('/customers', wrap(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2), phone: z.string().regex(/^[0-9+ -]{10,16}$/, 'Nomor HP tidak valid'), address: z.string().max(200).optional() }).parse(req.body);
  const { rows: [c] } = await pool.query('INSERT INTO customers(name,phone,address) VALUES ($1,$2,$3) RETURNING *', [b.name, b.phone, b.address ?? null]);
  res.status(201).json(c);
}));

// ---- orders ----
const ORDER_SQL = `
  SELECT o.id, o.order_no, o.status, o.is_draft, o.note, o.subtotal, o.discount_pct, o.total,
         o.payment_method, o.paid_amount, o.paid_at, (o.paid_at IS NOT NULL) AS paid,
         GREATEST(o.paid_amount - o.total, 0) AS change_amount,
         o.est_ready_at, o.shelf_code, o.created_at, o.picked_up_at, o.fulfillment, o.delivery_address, o.garment_count,
         c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone, a.name AS aroma, u.name AS cashier,
         COALESCE((SELECT json_agg(json_build_object('name',i.service_name,'qty',i.qty,'unit',i.unit,'unit_price',i.unit_price,'line_total',i.line_total,'category',(SELECT sv.category FROM services sv WHERE sv.id=i.service_id)) ORDER BY i.id)
                   FROM order_items i WHERE i.order_id=o.id), '[]') AS items
  FROM orders o JOIN customers c ON c.id=o.customer_id
  LEFT JOIN aromas a ON a.id=o.aroma_id LEFT JOIN users u ON u.id=o.cashier_id`;

const OrderIn = z.object({
  customer_id: z.number().int(), aroma_id: z.number().int().optional(), note: z.string().max(300).optional(),
  discount_pct: z.number().int().min(0).max(30).default(0),
  payment_method: z.enum(['tunai', 'qris', 'transfer', 'nanti']),
  paid_amount: z.number().int().min(0).default(0), is_draft: z.boolean().default(false),
  fulfillment: z.enum(['ambil', 'antar']).default('ambil'), delivery_address: z.string().trim().max(200).optional(),
  garment_count: z.number().int().min(1).max(999).optional(),
  items: z.array(z.object({
    service_id: z.number().int(),
    qty: z.number().positive().max(999),
    custom_price: z.number().int().min(1).max(100000000).optional(),
  })).min(1).max(30),
});

app.post('/orders', wrap(async (req, res) => {
  const b = OrderIn.parse(req.body);
  if (b.fulfillment === 'antar' && (b.delivery_address || '').length < 5) return res.status(400).json({ error: 'Alamat pengantaran wajib diisi (minimal 5 karakter)' });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const ids = [...new Set(b.items.map(i => i.service_id))];
    const { rows: svcs } = await c.query('SELECT * FROM services WHERE active AND id = ANY($1)', [ids]);
    if (svcs.length !== ids.length) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Ada layanan yang tidak ditemukan atau nonaktif' }); }
    const by = Object.fromEntries(svcs.map(s => [s.id, s]));
    const lines = [];
    for (const i of b.items) {
      const s = by[i.service_id];
      const unitPrice = s.price === 0 ? (i.custom_price || 0) : s.price;
      if (s.price === 0 && !(unitPrice > 0)) { await c.query('ROLLBACK'); return res.status(400).json({ error: `Isi harga manual untuk ${s.name}` }); }
      if (s.unit === 'pcs' && !Number.isInteger(i.qty)) { await c.query('ROLLBACK'); return res.status(400).json({ error: `${s.name} harus bilangan bulat (pcs)` }); }
      lines.push({ ...i, s, unitPrice, amt: Math.round(i.qty * unitPrice) });
    }
    const subtotal = lines.reduce((a, l) => a + l.amt, 0);
    const total = Math.round(subtotal * (100 - b.discount_pct) / 100);
    const pay = b.is_draft || b.payment_method === 'nanti' ? { amt: 0, paid: false }
      : b.payment_method === 'tunai' ? { amt: b.paid_amount, paid: true } : { amt: total, paid: true };
    if (pay.paid && pay.amt < total) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Uang diterima kurang dari total tagihan' }); }
    const est = Math.max(...lines.map(l => l.s.est_hours));
    const { rows: [o] } = await c.query(
      `INSERT INTO orders(customer_id,cashier_id,aroma_id,note,subtotal,discount_pct,total,is_draft,payment_method,paid_amount,paid_at,est_ready_at,fulfillment,delivery_address,garment_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $11 THEN now() END, now() + make_interval(hours => $12),$13,$14,$15) RETURNING id`,
      [b.customer_id, req.user.sub, b.aroma_id ?? null, b.note ?? null, subtotal, b.discount_pct, total, b.is_draft, b.payment_method, pay.amt, pay.paid, est,
       b.fulfillment, b.fulfillment === 'antar' ? b.delivery_address : null, b.garment_count ?? null]);
    for (const l of lines)
      await c.query('INSERT INTO order_items(order_id,service_id,service_name,unit,qty,unit_price) VALUES ($1,$2,$3,$4,$5,$6)', [o.id, l.service_id, l.s.name, l.s.unit, l.qty, l.unitPrice]);
    await c.query('COMMIT');
    res.status(201).json((await pool.query(ORDER_SQL + ' WHERE o.id=$1', [o.id])).rows[0]);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

app.get('/orders', wrap(async (req, res) => {
  const q = z.object({
    status: z.enum(STATUSES).optional(), paid: z.enum(['true', 'false']).optional(), q: z.string().optional(),
    from: z.string().date().optional(), to: z.string().date().optional(),
    drafts: z.enum(['true']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
  }).parse(req.query);
  const w = [q.drafts ? 'o.is_draft' : 'NOT o.is_draft'], p = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replace('?', '$' + p.length)); };
  if (q.status) add('o.status = ?', q.status);
  if (q.paid) w.push(q.paid === 'true' ? 'o.paid_at IS NOT NULL' : 'o.paid_at IS NULL');
  if (q.q) { p.push(`%${q.q.replace(/[%_]/g, '')}%`); w.push(`(o.order_no ILIKE $${p.length} OR c.name ILIKE $${p.length} OR c.phone LIKE $${p.length})`); }
  if (q.from) add("o.created_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Jakarta'", q.from);
  if (q.to) add("o.created_at < ((?::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'", q.to);
  p.push(q.limit, q.offset);
  res.json((await pool.query(`${ORDER_SQL} WHERE ${w.join(' AND ')} ORDER BY o.created_at DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p)).rows);
}));

app.get('/orders/:id', wrap(async (req, res) => {
  const { rows: [o] } = await pool.query(ORDER_SQL + ' WHERE o.id=$1 OR o.order_no=$2', [Number(req.params.id) || 0, req.params.id]);
  o ? res.json(o) : res.status(404).json({ error: 'Pesanan tidak ditemukan' });
}));

// Maju satu tahap. Dari "siap" -> "diambil" untuk pesanan belum lunas wajib kirim payment.
app.patch('/orders/:id/status', wrap(async (req, res) => {
  const b = z.object({
    status: z.enum(STATUSES), shelf_code: z.string().max(20).optional(),
    garment_count: z.number().int().min(1).max(999).optional(),
    payment: z.object({ method: z.enum(['tunai', 'qris', 'transfer']), paid_amount: z.number().int().min(0) }).optional(),
  }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.user_id', $1, true)", [String(req.user.sub)]);
    const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 AND NOT is_draft FOR UPDATE', [req.params.id]);
    if (!o) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Pesanan tidak ditemukan' }); }
    if (STATUSES.indexOf(b.status) !== STATUSES.indexOf(o.status) + 1) { await c.query('ROLLBACK'); return res.status(409).json({ error: `Status harus maju satu tahap dari "${o.status}"` }); }
    if (b.status === 'proses' && !b.garment_count && !o.garment_count) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Isi jumlah pakaian sebelum mulai proses' }); }
    if (b.payment && !o.paid_at) {
      const amt = b.payment.method === 'tunai' ? b.payment.paid_amount : o.total;
      if (amt < o.total) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Uang diterima kurang dari total tagihan' }); }
      await c.query('UPDATE orders SET payment_method=$2, paid_amount=$3, paid_at=now() WHERE id=$1', [o.id, b.payment.method, amt]);
    }
    await c.query('UPDATE orders SET status=$2, shelf_code=COALESCE($3, shelf_code), garment_count=COALESCE($4, garment_count) WHERE id=$1', [o.id, b.status, b.shelf_code ?? null, b.garment_count ?? null]);
    await c.query('COMMIT');
    res.json((await pool.query(ORDER_SQL + ' WHERE o.id=$1', [o.id])).rows[0]);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}));

app.get('/stats/summary', auth('owner', 'kasir'), wrap(async (_req, res) => {
  const { rows: [r] } = await pool.query(`
    SELECT count(*)::int AS nota,
           count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS lunas,
           COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL),0)::int AS pendapatan,
           COALESCE(sum(total) FILTER (WHERE paid_at IS NULL),0)::int AS piutang,
           count(*) FILTER (WHERE paid_at IS NULL)::int AS piutang_nota,
           count(*) FILTER (WHERE status='antrian')::int AS antrian, count(*) FILTER (WHERE status='proses')::int AS proses,
           count(*) FILTER (WHERE status='siap')::int AS siap, count(*) FILTER (WHERE status='diambil')::int AS diambil
    FROM orders WHERE NOT is_draft`);
  res.json(r);
}));

app.get('/stats/dashboard', auth('owner'), wrap(async (req, res) => {
  const q = z.object({ from: z.string().date().optional(), to: z.string().date().optional() }).parse(req.query);
  const fmt = d => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const today = fmt(new Date());
  const to = q.to || today;
  const from = q.from || fmt(new Date(new Date(to + 'T12:00:00Z').getTime() - 13 * 864e5));
  if (from > to) return res.status(400).json({ error: 'Tanggal awal tidak boleh setelah tanggal akhir' });

  const [sumQ, dailyQ, payQ, svcQ, recQ] = await Promise.all([
    pool.query(`
      SELECT
        count(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = $3::date)::int AS today_nota,
        count(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = $3::date AND paid_at IS NOT NULL)::int AS today_lunas,
        COALESCE(sum(total) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = $3::date AND paid_at IS NOT NULL), 0)::int AS today_pendapatan,
        count(*) FILTER (WHERE created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta' AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')::int AS period_nota,
        count(*) FILTER (WHERE created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta' AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta' AND paid_at IS NOT NULL)::int AS period_lunas,
        COALESCE(sum(total) FILTER (WHERE created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta' AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta' AND paid_at IS NOT NULL), 0)::int AS period_pendapatan,
        COALESCE(sum(total) FILTER (WHERE created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta' AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta' AND paid_at IS NULL), 0)::int AS period_piutang,
        count(*) FILTER (WHERE paid_at IS NULL)::int AS piutang_nota,
        COALESCE(sum(total) FILTER (WHERE paid_at IS NULL), 0)::int AS piutang,
        COALESCE(sum(total) FILTER (WHERE paid_at IS NOT NULL), 0)::int AS total_pendapatan,
        count(*) FILTER (WHERE status='antrian')::int AS antrian,
        count(*) FILTER (WHERE status='proses')::int AS proses,
        count(*) FILTER (WHERE status='siap')::int AS siap,
        count(*) FILTER (WHERE status='diambil')::int AS diambil
      FROM orders WHERE NOT is_draft`, [from, to, today]),
    pool.query(`
      SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
             count(o.id)::int AS nota,
             COALESCE(sum(o.total) FILTER (WHERE o.paid_at IS NOT NULL), 0)::int AS pendapatan,
             COALESCE(sum(o.total) FILTER (WHERE o.paid_at IS NULL), 0)::int AS piutang
      FROM generate_series($1::date, $2::date, interval '1 day') AS d
      LEFT JOIN orders o
        ON NOT o.is_draft
       AND (o.created_at AT TIME ZONE 'Asia/Jakarta')::date = d::date
      GROUP BY d
      ORDER BY d`, [from, to]),
    pool.query(`
      SELECT CASE WHEN paid_at IS NULL THEN 'nanti' ELSE payment_method::text END AS method,
             count(*)::int AS count,
             COALESCE(sum(total), 0)::int AS total
      FROM orders
      WHERE NOT is_draft
        AND created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta'
        AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'
      GROUP BY 1
      ORDER BY total DESC`, [from, to]),
    pool.query(`
      SELECT i.service_name AS name, i.unit,
             count(DISTINCT i.order_id)::int AS orders,
             COALESCE(sum(i.qty), 0)::float8 AS qty,
             COALESCE(sum(i.line_total), 0)::int AS total
      FROM order_items i
      JOIN orders o ON o.id = i.order_id
      WHERE NOT o.is_draft
        AND o.created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Jakarta'
        AND o.created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'
      GROUP BY i.service_name, i.unit
      ORDER BY total DESC, orders DESC
      LIMIT 6`, [from, to]),
    pool.query(`
      SELECT o.id, o.order_no, o.status, o.total, o.created_at, o.fulfillment,
             c.name AS customer_name, c.phone AS customer_phone
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      WHERE NOT o.is_draft AND o.paid_at IS NULL
      ORDER BY o.created_at ASC
      LIMIT 20`),
  ]);

  const s = sumQ.rows[0];
  res.json({
    range: { from, to },
    today: { nota: s.today_nota, lunas: s.today_lunas, pendapatan: s.today_pendapatan },
    period: { nota: s.period_nota, lunas: s.period_lunas, pendapatan: s.period_pendapatan, piutang: s.period_piutang },
    overall: {
      total_pendapatan: s.total_pendapatan,
      piutang: s.piutang,
      piutang_nota: s.piutang_nota,
      antrian: s.antrian, proses: s.proses, siap: s.siap, diambil: s.diambil,
    },
    daily: dailyQ.rows,
    by_payment: payQ.rows,
    top_services: svcQ.rows,
    receivables: recQ.rows,
  });
}));

app.use((e, _req, res, _next) => {
  if (e.name === 'ZodError') return res.status(400).json({ error: 'Input tidak valid', detail: e.issues.map(i => `${i.path.join('.')}: ${i.message}`) });
  if (e.code === '23505') return res.status(409).json({ error: 'Data sudah ada (duplikat nama atau nomor HP)' });
  if (e.code === '23503') return res.status(400).json({ error: 'Referensi data tidak valid' });
  if (e.code === 'P0001') return res.status(409).json({ error: e.message });
  console.error(e); res.status(500).json({ error: 'Terjadi kesalahan server' });
});

if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  const server = app.listen(port, () => console.log('API siap di port', port));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => server.close(() => pool.end().then(() => process.exit(0))));
}

export default app;
>>>>>>> 4efaa8cc5de6ba8e653f888724f9a559f1ec5c0a
