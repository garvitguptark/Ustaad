// Storage. With DATABASE_URL set, everything lives in PostgreSQL (AlloyDB on Google Cloud), so it survives restarts
// and redeploys. Without it, one SQLite file in DATA_DIR, for local use. Every query is async either way, and the
// SQL below is written to run unchanged on both (placeholders are "?"; PostgreSQL gets them renumbered to $1, $2…).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || path.join(import.meta.dirname, 'data');
const LEGACY_FRAMES_DIR = path.join(DATA_DIR, 'frames'); // step pictures used to be files here
const PG = !!process.env.DATABASE_URL;

let driver;
if (PG) {
  const { default: pg } = await import('pg');
  // DATABASE_SSL=off for a local database. Otherwise traffic is encrypted; "verify" also checks the server certificate.
  // ponytail: "require" encrypts without checking who the server is; use "verify" with the server's CA, or the AlloyDB connector, for production.
  const mode = process.env.DATABASE_SSL || 'require';
  // A dropped connection must fail, not hang: a hung query holds one of the five connections forever.
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 10000, query_timeout: 15000, keepAlive: true,
    ssl: mode === 'off' ? false : { rejectUnauthorized: mode === 'verify' } });
  const numbered = sql => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  driver = {
    all: async (sql, p) => (await pool.query(numbered(sql), p)).rows,
    run: async (sql, p) => ({ changes: (await pool.query(numbered(sql), p)).rowCount }),
    exec: sql => pool.query(sql),
    close: () => pool.end(),
  };
} else {
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const lite = new DatabaseSync(path.join(DATA_DIR, 'ustaad.db'));
  lite.exec('PRAGMA journal_mode = WAL');
  driver = {
    all: async (sql, p) => lite.prepare(sql).all(...p),
    run: async (sql, p) => ({ changes: Number(lite.prepare(sql).run(...p).changes) }),
    exec: async sql => lite.exec(sql),
    close: async () => lite.close(),
  };
}

export const db = {
  kind: PG ? 'postgres' : 'sqlite',
  all: (sql, ...p) => driver.all(sql, p),
  get: async (sql, ...p) => (await driver.all(sql, p))[0],
  run: (sql, ...p) => driver.run(sql, p),
  close: () => driver.close(),
};

const AUTO_ID = PG ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY', BLOB = PG ? 'BYTEA' : 'BLOB';
await driver.exec(`
  CREATE TABLE IF NOT EXISTS procedures (id TEXT PRIMARY KEY, title TEXT, status TEXT, stage TEXT, data TEXT, created TEXT);
  CREATE TABLE IF NOT EXISTS translations (proc_id TEXT, lang TEXT, data TEXT, PRIMARY KEY (proc_id, lang));
  CREATE TABLE IF NOT EXISTS frames (proc_id TEXT, n INTEGER, jpeg ${BLOB}, PRIMARY KEY (proc_id, n));
  CREATE TABLE IF NOT EXISTS run_frames (run_id TEXT, step INTEGER, jpeg ${BLOB}, created TEXT, PRIMARY KEY (run_id, step));
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, proc_id TEXT, worker TEXT, lang TEXT, started TEXT, ended TEXT,
    cur INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, signed_by TEXT, signed_at TEXT);
  CREATE TABLE IF NOT EXISTS events (id ${AUTO_ID}, run_id TEXT, t TEXT, kind TEXT, step INTEGER, detail TEXT);
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS leads (id ${AUTO_ID}, created TEXT, name TEXT, email TEXT, phone TEXT, company TEXT,
    role TEXT, city TEXT, workers TEXT, industry TEXT, message TEXT);
`);
// A restart kills any in-flight video processing, so don't leave those spinning forever.
await db.run(`UPDATE procedures SET status = 'failed', stage = 'Server restarted during processing. Upload the video again.' WHERE status IN ('processing', 'waiting')`);

export const now = () => new Date().toISOString();

// Settings are read on every procedure build, so they are kept in memory and written through to the database.
// ponytail: the cache assumes one server instance (Cloud Run max-instances 1); read through to the database if that changes.
const settings = new Map((await db.all('SELECT k, v FROM settings')).map(r => [r.k, r.v]));
export const getSetting = k => settings.get(k);
export async function setSetting(k, v) {
  await db.run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, v);
  settings.set(k, v);
}

// Secret that signs login cookies; created once per database.
export const SECRET = getSetting('secret') || await (async () => { const s = crypto.randomBytes(32).toString('hex'); await setSetting('secret', s); return s; })();

export async function getProcedure(id) {
  const r = await db.get('SELECT * FROM procedures WHERE id = ?', id);
  if (!r) return null;
  const data = r.data ? JSON.parse(r.data) : {};
  return { id: r.id, title: r.title, status: r.status, stage: r.stage, created: r.created, steps: [], safety_gear: [], ...data, title: r.title };
}

// ---------- step pictures ----------
export const putFrame = (procId, n, jpeg) =>
  db.run('INSERT INTO frames (proc_id, n, jpeg) VALUES (?, ?, ?) ON CONFLICT (proc_id, n) DO UPDATE SET jpeg = excluded.jpeg', procId, n, jpeg);
export async function getFrame(procId, n) {
  const r = await db.get('SELECT jpeg FROM frames WHERE proc_id = ? AND n = ?', procId, n);
  return r ? Buffer.from(r.jpeg) : null;
}
export const frameSteps = async procId => new Set((await db.all('SELECT n FROM frames WHERE proc_id = ?', procId)).map(r => Number(r.n)));
export const putRunFrame = (runId, step, jpeg) =>
  db.run('INSERT INTO run_frames (run_id, step, jpeg, created) VALUES (?, ?, ?, ?) ON CONFLICT (run_id, step) DO UPDATE SET jpeg = excluded.jpeg', runId, step, jpeg, now());
export async function getRunFrame(runId, step) {
  const r = await db.get('SELECT jpeg FROM run_frames WHERE run_id = ? AND step = ?', runId, step);
  return r ? Buffer.from(r.jpeg) : null;
}

export const deleteProcedure = async id => {
  for (const t of ['procedures WHERE id', 'translations WHERE proc_id', 'frames WHERE proc_id']) await db.run(`DELETE FROM ${t} = ?`, id);
};
// A training run with its step log and saved pictures. Returns how many runs were removed (0 or 1).
export const deleteRun = async id => {
  for (const t of ['events WHERE run_id', 'run_frames WHERE run_id']) await db.run(`DELETE FROM ${t} = ?`, id);
  return (await db.run('DELETE FROM runs WHERE id = ?', id)).changes;
};
// One-time move of pictures saved as files by older versions into the database.
if (fs.existsSync(LEGACY_FRAMES_DIR) && !(await db.get('SELECT n FROM frames LIMIT 1'))) {
  for (const f of fs.readdirSync(LEGACY_FRAMES_DIR)) {
    const m = /^([0-9a-f-]{36})-(\d+)\.jpg$/.exec(f);
    if (m) await putFrame(m[1], +m[2], fs.readFileSync(path.join(LEGACY_FRAMES_DIR, f)));
  }
}

// ---------- task search ----------
// Lowercase, unify look-alike characters, and keep letters (any script, with their vowel marks) and digits.
const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const words = s => norm(s).split(' ').filter(Boolean);
// True when a and b differ by at most one inserted, deleted or changed character (catches most typos).
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
// How well one search term matches a field's words: 1 for a word starting with it, 0.5 for a one-letter typo, else 0.
const termHit = (term, ws) => ws.some(w => w.startsWith(term)) ? 1 : term.length >= 5 && ws.some(w => oneEdit(term, w.slice(0, term.length + 1)) || oneEdit(term, w)) ? 0.5 : 0;

// Ranks ready procedures for a query across title, safety gear, tools and every step, in English and in any saved
// translation, so a worker can search in Hindi or Tamil. Every term must match somewhere. Empty query = newest first.
// ponytail: scans every procedure per search; fine for a plant's few hundred tasks, move to a database index past ~10,000.
export async function searchProcedures(q, lang = '', limit = 20) {
  const terms = [...new Set(words(q))].slice(0, 8);
  const trs = {};
  for (const t of await db.all('SELECT proc_id, lang, data FROM translations')) (trs[t.proc_id] ||= {})[t.lang] = JSON.parse(t.data);
  const out = [];
  for (const r of await db.all(`SELECT id, title, data, created FROM procedures WHERE status = 'ready'`)) {
    const p = JSON.parse(r.data), local = trs[r.id] || {};
    const fields = [ // [weight, text, label for the snippet]
      [5, r.title], ...Object.values(local).map(t => [4, t.title]),
      [2, (p.safety_gear || []).join(' ')],
      ...p.steps.flatMap((s, i) => [[2, (s.tools || []).join(' '), `Step ${i + 1}: ${s.instruction}`], [1, `${s.instruction} ${s.quality_check || ''} ${s.safety_warning || ''}`, `Step ${i + 1}: ${s.instruction}`]]),
      ...Object.values(local).flatMap(t => (t.steps || []).map((s, i) => [1, `${s.instruction} ${s.quality_check || ''} ${s.safety_warning || ''}`, `Step ${i + 1}: ${s.instruction}`])),
    ].map(([w, text, label]) => ({ w, ws: words(text), label }));
    let score = 0, snippet = '';
    const matchedAll = terms.every(term => {
      let best = 0;
      for (const f of fields) {
        const h = termHit(term, f.ws) * f.w;
        if (h) { score += h; if (h > best) best = h; if (!snippet && f.label) snippet = f.label; }
      }
      return best > 0;
    });
    if (!matchedAll) continue;
    out.push({ id: r.id, title: r.title, local: local[lang]?.title || '', steps: p.steps.length, snippet, score, created: r.created });
  }
  return out.sort((a, b) => b.score - a.score || b.created.localeCompare(a.created)).slice(0, limit);
}

// A run where the trainee tapped through the steps because the AI coach was unavailable (see coach.js).
export const GUIDED = 'guided mode';
const isGuided = `CAST(EXISTS (SELECT 1 FROM events g WHERE g.run_id = r.id AND g.kind = 'note' AND g.detail LIKE '${GUIDED}%') AS INTEGER) AS guided`;

export const logEvent = (runId, kind, step, detail = '') =>
  db.run('INSERT INTO events (run_id, t, kind, step, detail) VALUES (?, ?, ?, ?, ?)', runId, now(), kind, step ?? null, detail);

// Skill status of one worker on one procedure, from all their runs on it.
export function skillStatus(runs) {
  if (runs.some(r => r.completed && r.signed_by)) return 'certified';
  if (runs.some(r => r.completed)) return 'awaiting sign-off';
  return runs.length ? 'in training' : '';
}

export const putTranslation = (procId, lang, data) =>
  db.run('INSERT INTO translations (proc_id, lang, data) VALUES (?, ?, ?) ON CONFLICT (proc_id, lang) DO UPDATE SET data = excluded.data', procId, lang, JSON.stringify(data));

// ---------- self-improving procedures ----------
// A supervisor can reword a step that keeps causing mistakes. Every change is kept in the procedure's own JSON
// (version, history), so no new table, and old runs can still be judged against the wording they were coached with.

// The steps as they were worded at a given time: changes made after it are undone, newest first.
export function stepsAt(p, when) {
  const steps = (p.steps || []).map(s => ({ ...s }));
  let version = p.version || 1;
  for (const h of [...(p.history || [])].reverse()) {
    if (h.at <= when) break;
    if (steps[h.step - 1]) steps[h.step - 1].instruction = h.before;
    version--;
  }
  return { steps, version };
}

// Mistakes logged on one step, newest first: what a clearer instruction has to prevent.
export const stepMistakes = async (procId, step) => (await db.all(`SELECT e.detail FROM events e JOIN runs r ON r.id = e.run_id
  WHERE r.proc_id = ? AND e.step = ? AND e.kind = 'error' ORDER BY e.id DESC LIMIT 30`, procId, step)).map(r => r.detail);

// Mistakes on a step against the runs that reached it. With `since` (the step's last rewording), split into before and after.
export async function stepStats(procId, step, since = '') {
  const rows = await db.all(`SELECT r.started, (SELECT CAST(COUNT(*) AS INTEGER) FROM events e WHERE e.run_id = r.id AND e.kind = 'error' AND e.step = ?) AS errors
    FROM runs r WHERE r.proc_id = ? AND r.cur >= ?`, step, procId, step - 1);
  const sum = list => ({ runs: list.length, errors: list.reduce((a, r) => a + Number(r.errors), 0) });
  return since ? { before: sum(rows.filter(r => r.started < since)), after: sum(rows.filter(r => r.started >= since)) } : sum(rows);
}

// Rewords one step and records the change. Saved translations no longer match, so they are deleted; their languages
// are returned so the caller can translate again.
// ponytail: read-modify-write without a lock; two supervisors rewording the same procedure in the same second could lose one change.
export async function rewordStep(procId, n, instruction, by) {
  const r = await db.get('SELECT data FROM procedures WHERE id = ?', procId), p = r && JSON.parse(r.data);
  if (!p?.steps?.[n - 1]) throw new Error('No such step');
  const before = p.steps[n - 1].instruction;
  if (before === instruction) return { version: p.version || 1, langs: [] };
  p.version = (p.version || 1) + 1;
  (p.history ||= []).push({ version: p.version, step: n, before, after: instruction, at: now(), by });
  p.steps[n - 1].instruction = instruction;
  await db.run('UPDATE procedures SET data = ? WHERE id = ?', JSON.stringify(p), procId);
  const langs = (await db.all('SELECT lang FROM translations WHERE proc_id = ?', procId)).map(t => t.lang);
  await db.run('DELETE FROM translations WHERE proc_id = ?', procId);
  return { version: p.version, langs };
}

export async function dashboard() {
  const procs = (await db.all(`SELECT id, title, data FROM procedures WHERE status = 'ready' ORDER BY created`))
    .map(p => { const data = JSON.parse(p.data); return { id: p.id, title: p.title, steps: data.steps, history: data.history || [] }; });
  const runs = await db.all(`SELECT r.*, p.title AS proc_title,
      (SELECT CAST(COUNT(*) AS INTEGER) FROM events e WHERE e.run_id = r.id AND e.kind = 'error') AS errors, ${isGuided}
    FROM runs r LEFT JOIN procedures p ON p.id = r.proc_id ORDER BY r.started DESC`);
  const workers = [...new Set(runs.map(r => r.worker))].sort();
  const matrix = workers.map(w => ({ worker: w, skills: procs.map(p => skillStatus(runs.filter(r => r.worker === w && r.proc_id === p.id))) }));
  const errs = await db.all(`SELECT r.proc_id, e.step, CAST(COUNT(*) AS INTEGER) AS n FROM events e JOIN runs r ON r.id = e.run_id
    WHERE e.kind = 'error' AND e.step IS NOT NULL GROUP BY r.proc_id, e.step ORDER BY n DESC`);
  const problemSteps = [];
  for (const e of errs.slice(0, 8)) {
    const p = procs.find(x => x.id === e.proc_id);
    if (!p) continue;
    const change = p.history.findLast(h => h.step === e.step); // its latest rewording, if any
    problemSteps.push({ procId: p.id, procedure: p.title, step: e.step, instruction: p.steps[e.step - 1]?.instruction || '', errors: e.n,
      stats: await stepStats(p.id, e.step, change?.at), change: change && { at: change.at, by: change.by, before: change.before, version: change.version } });
  }
  const leads = await db.all('SELECT * FROM leads ORDER BY id DESC LIMIT 50');
  return { procedures: procs.map(p => ({ id: p.id, title: p.title, steps: p.steps.length })), runs, matrix, problemSteps, leads };
}

const cell = v => { // quote for CSV, and stop Excel treating a worker's name as a formula
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export async function exportCsv() {
  const rows = [['run_id', 'worker', 'procedure', 'language', 'started', 'ended', 'duration_seconds', 'steps_done', 'steps_total', 'completed', 'errors', 'error_details', 'step_timings_seconds', 'checked_by', 'signed_off_by', 'signed_off_at']];
  for (const r of await db.all(`SELECT r.*, p.title AS proc_title, p.data, ${isGuided} FROM runs r LEFT JOIN procedures p ON p.id = r.proc_id ORDER BY r.started`)) {
    const events = await db.all(`SELECT t, kind, step, detail FROM events WHERE run_id = ? ORDER BY id`, r.id);
    const errs = events.filter(e => e.kind === 'error');

    // Calculate step durations: time from previous step (or run start) to each completed step
    const stepEvents = events.filter(e => e.kind === 'step' && e.step != null);
    let prevTime = r.started ? new Date(r.started).getTime() : NaN;
    const timings = [];
    for (const s of stepEvents) {
      const stepTime = s.t ? new Date(s.t).getTime() : NaN;
      if (!isNaN(prevTime) && !isNaN(stepTime) && stepTime >= prevTime) {
        const sec = Math.round((stepTime - prevTime) / 1000);
        timings.push(`step ${s.step}: ${sec}s`);
        prevTime = stepTime;
      }
    }

    // Total duration in seconds
    let totalSec = '';
    if (r.started && r.ended) {
      const st = new Date(r.started).getTime(), en = new Date(r.ended).getTime();
      if (!isNaN(st) && !isNaN(en) && en >= st) totalSec = Math.round((en - st) / 1000);
    }

    rows.push([r.id, r.worker, r.proc_title ?? '(deleted)', r.lang, r.started, r.ended, totalSec, r.cur, r.data ? JSON.parse(r.data).steps.length : '',
      r.completed ? 'yes' : 'no', errs.length, errs.map(e => `step ${e.step}: ${e.detail}`).join(' | '),
      timings.join(' | '),
      r.guided ? 'trainee taps (guided mode)' : 'camera + AI', r.signed_by, r.signed_at]);
  }
  return '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}

export const workerId = name => crypto.createHmac('sha256', SECRET).update(String(name || 'anon')).digest('hex').slice(0, 12);

// Exports step-labelled demonstration data for training automation cobots and robotics models
export async function exportRobotDemo() {
  const demos = [];
  const runs = await db.all(`SELECT r.*, p.title AS proc_title, p.data, ${isGuided} FROM runs r LEFT JOIN procedures p ON p.id = r.proc_id WHERE r.completed = 1 ORDER BY r.started DESC`);
  for (const r of runs) {
    const events = await db.all(`SELECT t, kind, step, detail FROM events WHERE run_id = ? ORDER BY id`, r.id);
    const runFrameRows = await db.all(`SELECT step FROM run_frames WHERE run_id = ?`, r.id);
    const confirmedFrames = new Set(runFrameRows.map(x => Number(x.step)));

    const procData = r.data ? JSON.parse(r.data) : { steps: [], safety_gear: [] };
    const asCoached = stepsAt(procData, r.started); // the wording this run was coached with, before any later rewording
    const stepEvents = events.filter(e => e.kind === 'step' && e.step != null);
    const errorEvents = events.filter(e => e.kind === 'error');

    let prevTime = r.started ? new Date(r.started).getTime() : NaN;
    const stepsData = [];
    for (const se of stepEvents) {
      const stepIdx = se.step - 1;
      const stepMeta = asCoached.steps[stepIdx] || {};
      const stepTime = se.t ? new Date(se.t).getTime() : NaN;
      const durationSec = (!isNaN(prevTime) && !isNaN(stepTime) && stepTime >= prevTime) ? Math.round((stepTime - prevTime) / 1000) : null;
      prevTime = stepTime;

      stepsData.push({
        step_number: se.step,
        instruction: stepMeta.instruction || '',
        tools: stepMeta.tools || [],
        quality_check: stepMeta.quality_check || '',
        safety_warning: stepMeta.safety_warning || '',
        duration_seconds: durationSec,
        has_verified_camera_picture: confirmedFrames.has(se.step),
        frame_url: confirmedFrames.has(se.step) ? `/api/runs/${r.id}/frames/${se.step}.jpg` : null,
        completed_at: se.t
      });
    }

    demos.push({
      run_id: r.id,
      task_title: r.proc_title || 'Procedure',
      procedure_version: asCoached.version,
      worker_anonymized_id: workerId(r.worker), // keyed hash: stable per worker, but can't be reversed by guessing names
      language: r.lang,
      verified_by: r.guided ? 'trainee_guided_tap' : 'multimodal_gemini_camera',
      supervisor_signed_off: !!r.signed_by,
      signed_off_at: r.signed_at || null,
      safety_gear_required: procData.safety_gear || [],
      error_count: errorEvents.length,
      errors_corrected: errorEvents.map(e => ({ step: e.step, detail: e.detail })),
      trajectory_steps: stepsData
    });
  }
  return { version: '1.0', format: 'ustaad_step_demonstration_dataset', exported_at: now(), total_demonstrations: demos.length, demonstrations: demos };
}
