// ponytail: one SQLite file via Node's built-in driver. Move to Firestore/BigQuery when more than one server instance runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const DATA_DIR = process.env.DATA_DIR || path.join(import.meta.dirname, 'data');
export const FRAMES_DIR = path.join(DATA_DIR, 'frames');
fs.mkdirSync(FRAMES_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'ustaad.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS procedures (id TEXT PRIMARY KEY, title TEXT, status TEXT, stage TEXT, data TEXT, created TEXT);
  CREATE TABLE IF NOT EXISTS translations (proc_id TEXT, lang TEXT, data TEXT, PRIMARY KEY (proc_id, lang));
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, proc_id TEXT, worker TEXT, lang TEXT, started TEXT, ended TEXT,
    cur INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, signed_by TEXT, signed_at TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, run_id TEXT, t TEXT, kind TEXT, step INTEGER, detail TEXT);
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY, created TEXT, name TEXT, email TEXT, phone TEXT, company TEXT,
    role TEXT, city TEXT, workers TEXT, industry TEXT, message TEXT);
`);
// A restart kills any in-flight video processing, so don't leave those spinning forever.
db.prepare(`UPDATE procedures SET status = 'failed', stage = 'Server restarted during processing. Upload the video again.' WHERE status = 'processing'`).run();

export const now = () => new Date().toISOString();
export const getSetting = k => db.prepare('SELECT v FROM settings WHERE k = ?').get(k)?.v;
export const setSetting = (k, v) => db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, v);

// Secret that signs login cookies; created once per data folder.
export const SECRET = getSetting('secret') || (() => { const s = crypto.randomBytes(32).toString('hex'); setSetting('secret', s); return s; })();

export function getProcedure(id) {
  const r = db.prepare('SELECT * FROM procedures WHERE id = ?').get(id);
  if (!r) return null;
  const data = r.data ? JSON.parse(r.data) : {};
  return { id: r.id, title: r.title, status: r.status, stage: r.stage, created: r.created, steps: [], safety_gear: [], ...data, title: r.title };
}

export const logEvent = (runId, kind, step, detail = '') =>
  db.prepare('INSERT INTO events (run_id, t, kind, step, detail) VALUES (?, ?, ?, ?, ?)').run(runId, now(), kind, step ?? null, detail);

// Skill status of one worker on one procedure, from all their runs on it.
export function skillStatus(runs) {
  if (runs.some(r => r.completed && r.signed_by)) return 'certified';
  if (runs.some(r => r.completed)) return 'awaiting sign-off';
  return runs.length ? 'in training' : '';
}

export function dashboard() {
  const procs = db.prepare(`SELECT id, title, data FROM procedures WHERE status = 'ready' ORDER BY created`).all()
    .map(p => ({ id: p.id, title: p.title, steps: JSON.parse(p.data).steps }));
  const runs = db.prepare(`SELECT r.*, p.title AS proc_title,
      (SELECT COUNT(*) FROM events e WHERE e.run_id = r.id AND e.kind = 'error') AS errors
    FROM runs r LEFT JOIN procedures p ON p.id = r.proc_id ORDER BY r.started DESC`).all();
  const workers = [...new Set(runs.map(r => r.worker))].sort();
  const matrix = workers.map(w => ({ worker: w, skills: procs.map(p => skillStatus(runs.filter(r => r.worker === w && r.proc_id === p.id))) }));
  const errs = db.prepare(`SELECT r.proc_id, e.step, COUNT(*) AS n FROM events e JOIN runs r ON r.id = e.run_id
    WHERE e.kind = 'error' AND e.step IS NOT NULL GROUP BY r.proc_id, e.step ORDER BY n DESC`).all();
  const problemSteps = errs.slice(0, 8).map(e => {
    const p = procs.find(x => x.id === e.proc_id);
    return p && { procedure: p.title, step: e.step, instruction: p.steps[e.step - 1]?.instruction || '', errors: e.n };
  }).filter(Boolean);
  const leads = db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 50').all();
  return { procedures: procs.map(p => ({ id: p.id, title: p.title, steps: p.steps.length })), runs, matrix, problemSteps, leads };
}

const cell = v => { // quote for CSV, and stop Excel treating a worker's name as a formula
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export function exportCsv() {
  const rows = [['run_id', 'worker', 'procedure', 'language', 'started', 'ended', 'steps_done', 'steps_total', 'completed', 'errors', 'error_details', 'signed_off_by', 'signed_off_at']];
  const getErrs = db.prepare(`SELECT step, detail FROM events WHERE run_id = ? AND kind = 'error' ORDER BY id`);
  for (const r of db.prepare('SELECT r.*, p.title AS proc_title, p.data FROM runs r LEFT JOIN procedures p ON p.id = r.proc_id ORDER BY r.started').all()) {
    const errs = getErrs.all(r.id);
    rows.push([r.id, r.worker, r.proc_title ?? '(deleted)', r.lang, r.started, r.ended, r.cur, r.data ? JSON.parse(r.data).steps.length : '',
      r.completed ? 'yes' : 'no', errs.length, errs.map(e => `step ${e.step}: ${e.detail}`).join(' | '), r.signed_by, r.signed_at]);
  }
  return '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}
