// Smallest check that fails if step tracking, search, records or storage break. Run: npm test
// With DATABASE_URL set it runs against that PostgreSQL database instead of SQLite; point it at an empty, throwaway one.
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ustaad-test-'));
const { applyToolCall } = await import('./coach.js');
const { skillStatus, exportCsv, exportRobotDemo, db, searchProcedures, putFrame, getFrame, putRunFrame, getRunFrame, frameSteps, deleteProcedure, dashboard, getSetting, setSetting, getProcedure, GUIDED, workerId } = await import('./db.js');

// ---------- step tracking ----------
const s = { cur: 0, total: 3 };
assert.match(applyToolCall(s, 'next_step', { step_number: 2 }).result, /Not accepted/); // cannot skip step 1
assert.equal(s.cur, 0);
assert.equal(applyToolCall(s, 'next_step', { step_number: 1 }).client.type, 'step');
assert.equal(applyToolCall(s, 'next_step', { step_number: 1 }).event, undefined);        // repeat is ignored
assert.equal(applyToolCall(s, 'flag_error', { step_number: 2, kind: 'incorrect', detail: 'loose' }).event.kind, 'error');
assert.equal(s.cur, 1);                                                                   // an error never advances
const cs = applyToolCall(s, 'flag_error', { step_number: 2, kind: 'cannot_see', detail: 'dark' });
assert.equal(cs.event.kind, 'note'); assert.equal(cs.client, undefined);                  // camera trouble is not a trainee mistake
assert.match(applyToolCall(s, 'next_step', { step_number: 9 }).result, /Invalid/);
assert.match(applyToolCall(s, 'next_step', {}).result, /Invalid/);
applyToolCall(s, 'next_step', { step_number: 2 });
assert.equal(applyToolCall(s, 'next_step', { step_number: 3 }).client.type, 'complete');
assert.equal(s.cur, 3);

assert.equal(skillStatus([]), '');
assert.equal(skillStatus([{ completed: 0 }]), 'in training');
assert.equal(skillStatus([{ completed: 0 }, { completed: 1 }]), 'awaiting sign-off');
assert.equal(skillStatus([{ completed: 1, signed_by: 'Meena' }]), 'certified');

// ---------- links and models ----------
const { youtubeId, rankModels } = await import('./gemini.js');
for (const link of ['https://www.youtube.com/watch?v=Qps9woUGkvI', 'https://youtu.be/Qps9woUGkvI?t=30', 'https://m.youtube.com/watch?v=Qps9woUGkvI&list=x',
  'https://www.youtube.com/shorts/Qps9woUGkvI', ' https://youtube.com/watch?v=Qps9woUGkvI '])
  assert.equal(youtubeId(link), 'Qps9woUGkvI', link);
for (const bad of ['', 'Qps9woUGkvI', 'https://evil.com/watch?v=Qps9woUGkvI', 'https://notyoutube.com/watch?v=Qps9woUGkvI', 'https://www.youtube.com/watch?v=short', 'javascript:alert(1)'])
  assert.equal(youtubeId(bad), '', bad);
// newest first, then Pro > Flash > Flash-Lite; non-text models are left out
assert.deepEqual(rankModels(['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-2.5-pro', 'gemini-nano-banana-2.1', 'gemini-3.8-live'])
  .map(m => m.name), ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.5-flash']);

// ---------- task search ----------
// ranks title over steps, every word must match, tolerates a typo, finds Hindi via saved translations
const addProc = (id, title, steps, created) => db.run(`INSERT INTO procedures (id, title, status, stage, data, created) VALUES (?, ?, 'ready', '', ?, ?)`,
  id, title, JSON.stringify({ title, safety_gear: ['Safety glasses'], steps }), created);
await addProc('p1', 'Crimping the 6-pin connector', [{ instruction: 'Strip 5 mm of insulation', tools: ['Wire stripper'] }, { instruction: 'Squeeze the crimper until it releases', tools: ['Crimping tool'] }], '2026-01-01');
await addProc('p2', 'Soldering a wire to a PCB', [{ instruction: 'Heat the joint and feed solder', tools: ['Soldering iron'] }, { instruction: 'Check the connector pins are straight' }], '2026-01-02');
await db.run(`INSERT INTO translations (proc_id, lang, data) VALUES ('p2', 'hi', ?)`, JSON.stringify({ title: 'पीसीबी पर तार की सोल्डरिंग', steps: [{ instruction: 'जोड़ को गरम करें' }, { instruction: 'पिन सीधे हैं, जाँचें' }] }));
const ids = async (q, lang) => (await searchProcedures(q, lang)).map(r => r.id);
assert.deepEqual(await ids('connector'), ['p1', 'p2']);           // title match outranks a step match
assert.deepEqual(await ids('crimp'), ['p1']);                      // word prefix
assert.deepEqual(await ids('solderng'), ['p2']);                   // one-letter typo
assert.deepEqual(await ids('soldering crimper'), []);              // every word must match the same task
assert.deepEqual(await ids('सोल्डरिंग'), ['p2']);                   // Hindi, from the saved translation
assert.equal((await searchProcedures('solder', 'hi'))[0].local, 'पीसीबी पर तार की सोल्डरिंग');
assert.match((await searchProcedures('iron'))[0].snippet, /^Step 1:/); // tools are found, snippet names the step
assert.deepEqual(await ids(''), ['p2', 'p1']);                     // empty search = newest first

// ---------- storage: pictures, settings, records ----------
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
await putFrame('p1', 1, jpeg); await putFrame('p1', 1, jpeg);       // saving twice replaces, never duplicates
assert.deepEqual(await getFrame('p1', 1), jpeg);
assert.deepEqual([...await frameSteps('p1')], [1]);
assert.equal(await getFrame('p1', 2), null);
await setSetting('modelSop', 'gemini-x'); await setSetting('modelSop', 'gemini-y');
assert.equal(getSetting('modelSop'), 'gemini-y');
assert.equal((await db.get(`SELECT v FROM settings WHERE k = 'modelSop'`)).v, 'gemini-y');

await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started, completed) VALUES ('r2', 'p1', 'Asha', 'hi', '2026-01-03', 1)`);
await db.run(`INSERT INTO events (run_id, t, kind, step, detail) VALUES ('r2', 'now', 'error', 2, 'incorrect: loose')`);
const d = await dashboard();
assert.equal(d.runs.find(r => r.id === 'r2').errors, 1);            // counts come back as numbers on both databases
assert.equal(d.runs.find(r => r.id === 'r2').guided, 0);
assert.equal(d.problemSteps[0].errors, 1);
assert.deepEqual(d.matrix, [{ worker: 'Asha', skills: ['awaiting sign-off', ''] }]);
await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('r3', 'p2', 'Ravi', 'ta', '2026-01-04')`);
await db.run(`INSERT INTO events (run_id, t, kind, step, detail) VALUES ('r3', 'now', 'note', 1, ?)`, `${GUIDED}: steps confirmed by the trainee`);
assert.equal((await dashboard()).runs.find(r => r.id === 'r3').guided, 1); // runs tapped through without the AI coach are marked
const csv = await exportCsv();
assert.ok(csv.includes('"trainee taps (guided mode)"')); // and say so in the CSV
assert.ok(csv.includes('step_timings_seconds'));        // timing column is exported
const signoff = () => db.run('UPDATE runs SET signed_by = ?, signed_at = ? WHERE id = ? AND completed = 1 AND signed_by IS NULL', 'Meena', 'now', 'r2');
assert.equal((await signoff()).changes, 1);
assert.equal((await signoff()).changes, 0);                         // a run can only be signed off once

await deleteProcedure('p1');
assert.equal(await getProcedure('p1'), null);
assert.equal(await getFrame('p1', 1), null);
assert.ok(await db.get(`SELECT id FROM runs WHERE id = 'r2'`));        // training records outlive the procedure

// ---------- verified run pictures & robot demo export ----------
await putRunFrame('r2', 1, Buffer.from(jpeg.toString('base64'), 'base64')); // the coach saves camera frames that arrive as base64
assert.deepEqual(await getRunFrame('r2', 1), jpeg);                            // and real JPEG bytes come back
const robotDemos = await exportRobotDemo();
assert.equal(robotDemos.format, 'ustaad_step_demonstration_dataset');
assert.ok(robotDemos.total_demonstrations >= 1);
const asha = robotDemos.demonstrations.find(x => x.run_id === 'r2');
assert.equal(asha.worker_anonymized_id, workerId('Asha'));
assert.notEqual(asha.worker_anonymized_id, crypto.createHash('sha256').update('Asha').digest('hex').slice(0, 12)); // not a guessable plain hash

await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('r1', 'gone', '=cmd()', 'hi', 'now')`);
assert.ok((await exportCsv()).includes(`"'=cmd()"`)); // spreadsheet formulas in names are neutralised

await db.close();
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`ok (${db.kind})`);
