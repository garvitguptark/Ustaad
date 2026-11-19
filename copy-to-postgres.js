// One-time copy of a local SQLite database (procedures, step pictures, translations, runs, records, pilot requests)
// into the PostgreSQL / AlloyDB database named by DATABASE_URL. Rows that already exist are left alone, so it is safe
// to run again. Usage:  DATABASE_URL=postgres://... node copy-to-postgres.js [path/to/ustaad.db]
import './env.js';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL to the PostgreSQL database to copy into.'); process.exit(1); }
const file = process.argv[2] || path.join(process.env.DATA_DIR || path.join(import.meta.dirname, 'data'), 'ustaad.db');
const src = new DatabaseSync(file, { readOnly: true });
const { db } = await import('./db.js'); // connects to DATABASE_URL and creates the tables

const has = t => src.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
const copy = async (table, cols, conflict) => {
  if (!has(table)) return console.log(`${table}: not in the source, skipped`);
  const rows = src.prepare(`SELECT ${cols.join(', ')} FROM ${table}`).all();
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT (${conflict}) DO NOTHING`;
  let added = 0;
  for (const r of rows) added += (await db.run(sql, ...cols.map(c => r[c] instanceof Uint8Array ? Buffer.from(r[c]) : r[c]))).changes;
  console.log(`${table}: ${added} of ${rows.length} copied`);
};
// Tables keyed by an automatic number can't detect a repeat, so they are copied only into an empty table.
const copyOnce = async (table, cols) => {
  if (!has(table)) return console.log(`${table}: not in the source, skipped`);
  if (await db.get(`SELECT 1 AS x FROM ${table} LIMIT 1`)) return console.log(`${table}: target already has rows, skipped`);
  const rows = src.prepare(`SELECT ${cols.join(', ')} FROM ${table} ORDER BY id`).all();
  for (const r of rows) await db.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map(c => r[c]));
  console.log(`${table}: ${rows.length} copied`);
};

await copy('procedures', ['id', 'title', 'status', 'stage', 'data', 'created'], 'id');
await copy('translations', ['proc_id', 'lang', 'data'], 'proc_id, lang');
await copy('frames', ['proc_id', 'n', 'jpeg'], 'proc_id, n');
await copy('runs', ['id', 'proc_id', 'worker', 'lang', 'started', 'ended', 'cur', 'completed', 'signed_by', 'signed_at'], 'id');
await copyOnce('events', ['run_id', 't', 'kind', 'step', 'detail']);
await copyOnce('leads', ['created', 'name', 'email', 'phone', 'company', 'role', 'city', 'workers', 'industry', 'message']);
// Settings (chosen models) are copied, but not the cookie-signing secret: each database keeps its own.
if (has('settings')) for (const r of src.prepare(`SELECT k, v FROM settings WHERE k <> 'secret'`).all())
  await db.run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT (k) DO NOTHING', r.k, r.v);
await db.close();
console.log('done');
