import './env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer } from 'ws';
import { db, FRAMES_DIR, SECRET, now, getProcedure, setSetting, dashboard, exportCsv, searchProcedures } from './db.js';
import { LANGS, hasKey, listModels, sopModel, liveModel, buildProcedure, translateProcedure, youtubeId, rankModels } from './gemini.js';
import { handleCoach } from './coach.js';

const PORT = +process.env.PORT || 8000;
const PUBLIC = path.join(import.meta.dirname, 'public'); // the app, served at /app
const SITE = path.join(import.meta.dirname, 'site');     // the public website
const PAGES = { '/': 'index.html', '/how-it-works': 'how-it-works.html', '/pricing': 'pricing.html', '/pilot': 'pilot.html' };
const ACCESS = process.env.ACCESS_CODE || '', PIN = process.env.SUPERVISOR_PIN || '';
const MAX_VIDEO = 500 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---------- access: 0 = locked out, 1 = worker, 2 = supervisor ----------
const sign = role => `${role}.${crypto.createHmac('sha256', SECRET).update(role).digest('hex')}`;
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function level(req) {
  const c = /(?:^|;\s*)ustaad=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
  const role = c && safeEq(c, sign(c.split('.')[0])) ? c.split('.')[0] : '';
  const base = role === 'supervisor' ? 2 : role === 'worker' ? 1 : ACCESS ? 0 : 1;
  return base >= 1 && !PIN ? 2 : base; // no PIN configured: everyone who gets in is a supervisor (local testing)
}
const need = (req, lvl) => { if (level(req) < lvl) throw new HttpError(lvl === 2 ? 403 : 401, lvl === 2 ? 'Supervisor PIN needed' : 'Access code needed'); };
const cookie = (req, value, age = 30 * 86400) =>
  `ustaad=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
let badLogins = []; // ponytail: one global limiter, 10 wrong codes a minute. Per-device limits if plants share one server.
const questions = new Map(); // procedure id -> { text, options, answer } while a build waits for "switch model?"
let pilotPosts = []; // ponytail: one global limiter, 30 pilot requests an hour. Per-IP limits if the site gets real traffic.

// ---------- helpers ----------
const json = (res, body, status = 200, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
async function readBody(req, max) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, 'Too large'); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function readJson(req) { try { return JSON.parse((await readBody(req, 1e5)).toString() || '{}'); } catch (e) { throw e.status ? e : new HttpError(400, 'Bad JSON'); } }
const framePath = (id, n) => path.join(FRAMES_DIR, `${id}-${n}.jpg`);
const readyProc = id => { const p = UUID.test(id) && getProcedure(id); if (!p) throw new HttpError(404, 'Procedure not found'); return p; };

// ---------- API ----------
async function api(req, res, url) {
  const seg = url.pathname.split('/').slice(2), m = req.method, route = `${m} ${seg[0]}`;

  if (route === 'GET state') {
    const lvl = level(req);
    return json(res, { level: lvl, hasKey: hasKey(), langs: LANGS,
      procedures: lvl ? db.prepare('SELECT id, title, status, stage, created FROM procedures ORDER BY created DESC').all() : [],
      workers: lvl ? db.prepare('SELECT DISTINCT worker FROM runs ORDER BY worker').all().map(r => r.worker) : [] });
  }

  if (route === 'POST login') {
    const t = Date.now(); badLogins = badLogins.filter(x => t - x < 60000);
    if (badLogins.length >= 10) throw new HttpError(429, 'Too many wrong codes. Wait a minute.');
    const { code = '' } = await readJson(req);
    const role = PIN && safeEq(code, PIN) ? 'supervisor' : ACCESS && safeEq(code, ACCESS) ? 'worker' : '';
    if (!role) { badLogins.push(t); throw new HttpError(401, 'Wrong code'); }
    return json(res, { ok: true }, 200, { 'set-cookie': cookie(req, sign(role)) });
  }
  if (route === 'POST lock') { // supervisor hands the phone back
    const keep = ACCESS && level(req) >= 1;
    return json(res, { ok: true }, 200, { 'set-cookie': keep ? cookie(req, sign('worker')) : cookie(req, '', 0) });
  }

  if (route === 'POST procedures' && !seg[1]) {
    need(req, 1);
    if (!hasKey()) throw new HttpError(503, 'The server has no Gemini API key yet. Add GEMINI_API_KEY to .env and restart.');
    const mime = (req.headers['content-type'] || '').split(';')[0];
    const id = crypto.randomUUID(), tmp = path.join(os.tmpdir(), `ustaad-${id}`), title = (url.searchParams.get('title') || '').trim().slice(0, 120);
    let source;
    if (mime === 'application/json') { // a YouTube link instead of a file
      const yt = youtubeId((await readJson(req)).youtube);
      if (!yt) throw new HttpError(400, 'That is not a YouTube video link. Paste a link like https://www.youtube.com/watch?v=…');
      source = { youtube: yt };
    } else {
      if (!mime.startsWith('video/')) throw new HttpError(400, 'Upload a video file');
      let size = 0;
      try {
        await pipeline(req, async function* (src) { for await (const c of src) { size += c.length; if (size > MAX_VIDEO) throw new HttpError(413, 'Video is over 500 MB. Film a shorter clip.'); yield c; } }, fs.createWriteStream(tmp));
      } catch (e) { fs.rm(tmp, { force: true }, () => {}); throw e; }
      source = { path: tmp, mimeType: mime };
    }
    // The models the person ticked, best first. Without any, the default model and its backups are tried automatically.
    const models = [...new Set((url.searchParams.get('models') || '').split(',').map(s => s.trim()).filter(s => /^[\w.-]{1,100}$/.test(s)))].slice(0, 8);
    db.prepare(`INSERT INTO procedures (id, title, status, stage, created) VALUES (?, ?, 'processing', ?, ?)`).run(id, title || 'New procedure', source.youtube ? 'Link received' : 'Video received', now());
    const stage = db.prepare('UPDATE procedures SET stage = ? WHERE id = ?');
    // Pauses the build with a question the Film a task screen shows; the answer arrives at POST procedures/:id/answer.
    // Nobody answering for 15 minutes counts as Stop, so an abandoned upload doesn't wait forever.
    const ask = (text, options) => new Promise(resolve => {
      const timer = setTimeout(() => answer('stop'), 15 * 60e3);
      const answer = choice => { clearTimeout(timer); questions.delete(id); db.prepare(`UPDATE procedures SET status = 'processing' WHERE id = ?`).run(id); resolve(choice); };
      questions.set(id, { text, options, answer });
      db.prepare(`UPDATE procedures SET status = 'waiting', stage = ? WHERE id = ?`).run(text, id);
    });
    buildProcedure(source, s => stage.run(s, id), { models, ask })
      .then(p => db.prepare(`UPDATE procedures SET status = 'ready', stage = '', title = ?, data = ? WHERE id = ?`).run(title || p.title, JSON.stringify(p), id))
      .catch(e => { console.error('Procedure build failed:', e.message); db.prepare(`UPDATE procedures SET status = 'failed', stage = ? WHERE id = ?`).run(e.message.slice(0, 300), id); })
      .finally(() => fs.rm(tmp, { force: true }, () => {}));
    return json(res, { id }, 202);
  }

  if (route === 'GET models') { // procedure-writing models this key can use, best first, for the Film a task picker
    need(req, 1);
    let ranked = [];
    try { ranked = rankModels((await listModels()).sop); } catch (e) { return json(res, { models: [], preferred: sopModel(), error: e.message }); }
    return json(res, { models: ranked, preferred: sopModel() });
  }

  if (route === 'GET search') {
    need(req, 1);
    const lang = url.searchParams.get('lang') || '';
    return json(res, { results: searchProcedures((url.searchParams.get('q') || '').slice(0, 200), LANGS[lang] ? lang : '') });
  }

  if (seg[0] === 'procedures' && seg[1]) {
    const p = readyProc(seg[1]);
    if (m === 'POST' && seg[2] === 'answer') {
      need(req, 1);
      const q = questions.get(p.id), { choice } = await readJson(req);
      if (!q) throw new HttpError(409, 'This procedure is not waiting for an answer any more.');
      if (!Object.hasOwn(q.options, choice)) throw new HttpError(400, 'Pick one of the options');
      q.answer(choice);
      return json(res, { ok: true });
    }
    if (m === 'GET' && !seg[2]) {
      need(req, 1);
      const q = questions.get(p.id);
      if (q) p.question = { text: q.text, options: q.options };
      p.frames = p.steps.map((_, i) => fs.existsSync(framePath(p.id, i + 1)));
      const lang = url.searchParams.get('lang');
      if (p.status === 'ready' && lang && lang !== 'en' && LANGS[lang]) {
        const row = db.prepare('SELECT data FROM translations WHERE proc_id = ? AND lang = ?').get(p.id, lang);
        try {
          p.local = row ? JSON.parse(row.data) : await translateProcedure(p, lang);
          if (!row) db.prepare('INSERT OR REPLACE INTO translations (proc_id, lang, data) VALUES (?, ?, ?)').run(p.id, lang, JSON.stringify(p.local));
        } catch (e) { console.error('Translation failed:', e.message); } // the coach still speaks the language; cards fall back to English
      }
      return json(res, p);
    }
    if (m === 'PUT' && seg[2] === 'frames') {
      need(req, 1);
      const n = +seg[3];
      if (!(Number.isInteger(n) && n >= 1 && n <= p.steps.length)) throw new HttpError(400, 'No such step');
      const img = await readBody(req, 1.5e6);
      if (img[0] !== 0xff || img[1] !== 0xd8) throw new HttpError(400, 'Not a JPEG');
      fs.writeFileSync(framePath(p.id, n), img);
      return json(res, { ok: true });
    }
    if (m === 'DELETE' && !seg[2]) {
      need(req, 2);
      questions.get(p.id)?.answer('stop'); // a build waiting on "switch model?" ends instead of waiting 15 minutes
      db.prepare('DELETE FROM procedures WHERE id = ?').run(p.id);
      db.prepare('DELETE FROM translations WHERE proc_id = ?').run(p.id);
      p.steps.forEach((_, i) => fs.rm(framePath(p.id, i + 1), { force: true }, () => {}));
      return json(res, { ok: true }); // runs are kept: they are training records
    }
  }

  if (route === 'POST runs' && !seg[1]) {
    need(req, 1);
    const { procId, worker, lang } = await readJson(req), p = readyProc(String(procId));
    const name = String(worker || '').trim().slice(0, 80);
    if (p.status !== 'ready' || !name || !LANGS[lang]) throw new HttpError(400, 'Pick a task, a name and a language');
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO runs (id, proc_id, worker, lang, started) VALUES (?, ?, ?, ?, ?)').run(id, p.id, name, lang, now());
    return json(res, { id });
  }
  if (route === 'POST runs' && seg[2] === 'signoff') {
    need(req, 2);
    const name = String((await readJson(req)).name || '').trim().slice(0, 80);
    if (!name) throw new HttpError(400, 'Supervisor name needed');
    const r = db.prepare('UPDATE runs SET signed_by = ?, signed_at = ? WHERE id = ? AND completed = 1 AND signed_by IS NULL').run(name, now(), seg[1]);
    if (!r.changes) throw new HttpError(409, 'Only a completed, unsigned run can be signed off');
    return json(res, { ok: true });
  }

  if (route === 'POST pilot') { // public: the website's "Request a pilot" form
    const t = Date.now(); pilotPosts = pilotPosts.filter(x => t - x < 3600e3);
    if (pilotPosts.length >= 30) throw new HttpError(429, 'Too many requests right now. Please try again in a little while.');
    const b = await readJson(req);
    if (b.website) return json(res, { ok: true }); // honeypot filled in: a bot, so pretend it worked
    const f = (k, max = 120) => String(b[k] ?? '').trim().slice(0, max);
    const lead = { name: f('name'), email: f('email'), phone: f('phone', 30), company: f('company'), role: f('role'), city: f('city'),
      workers: f('workers', 30), industry: f('industry'), message: f('message', 2000) };
    if (!lead.name || !lead.company || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email))
      throw new HttpError(400, 'Please fill in your name, a valid work email and your company.');
    pilotPosts.push(t);
    db.prepare(`INSERT INTO leads (created, name, email, phone, company, role, city, workers, industry, message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(now(), ...Object.values(lead));
    console.log(`New pilot request: ${lead.company} (${lead.name})`);
    return json(res, { ok: true });
  }

  if (route === 'GET dashboard') { need(req, 2); return json(res, dashboard()); }
  if (route === 'GET export.csv') {
    need(req, 2);
    res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="ustaad-training-records-${now().slice(0, 10)}.csv"` });
    return res.end(exportCsv());
  }
  if (route === 'GET settings') {
    need(req, 2);
    let options = { sop: [], live: [] }, error = '', live = '';
    try { options = await listModels(); live = await liveModel(); } catch (e) { error = e.message; }
    return json(res, { modelSop: sopModel(), modelLive: live, options, error });
  }
  if (route === 'POST settings') {
    need(req, 2);
    const b = await readJson(req);
    for (const k of ['modelSop', 'modelLive']) if (typeof b[k] === 'string' && /^[\w.-]{1,100}$/.test(b[k])) setSetting(k, b[k]);
    return json(res, { ok: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
function serveFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    const f = /^\/frames\/([0-9a-f-]{36})\/(\d{1,3})\.jpg$/.exec(url.pathname);
    if (f) { need(req, 1); return serveFile(res, framePath(f[1], f[2])); }
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (PAGES[p]) return serveFile(res, path.join(SITE, PAGES[p]));
    if (p === '/app') return serveFile(res, path.join(PUBLIC, 'index.html'));
    const root = p.startsWith('/assets/') ? SITE : PUBLIC;
    let rel; try { rel = decodeURIComponent(p); } catch { throw new HttpError(400, 'Bad path'); }
    const file = path.join(root, path.normalize(rel));
    if (!file.startsWith(root + path.sep)) throw new HttpError(403, 'Forbidden');
    serveFile(res, file);
  } catch (e) {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.destroy();
    json(res, { error: e.status ? e.message : 'Server error' }, e.status || 500);
  }
});

// ---------- live coach socket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x'), run = url.searchParams.get('run') || '';
  let originHost = ''; try { originHost = new URL(req.headers.origin).host; } catch {}
  if (url.pathname !== '/ws/coach' || level(req) < 1 || originHost !== req.headers.host || !UUID.test(run)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => handleCoach(ws, run));
});

server.listen(PORT, () => {
  console.log(`Ustaad is running at http://localhost:${PORT}`);
  if (!hasKey()) console.log('! No GEMINI_API_KEY in .env: Capture and Coach will not work until you add one.');
  if (!ACCESS) console.log('! No ACCESS_CODE in .env: anyone who can reach this server can use it. Set one before sharing a link.');
  if (!PIN) console.log('! No SUPERVISOR_PIN in .env: everyone can sign off certifications.');
});
