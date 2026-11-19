// Smallest check that fails if step tracking or certification status breaks. Run: npm test
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ustaad-test-'));
const { applyToolCall } = await import('./coach.js');
const { skillStatus, exportCsv, db } = await import('./db.js');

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

const { youtubeId } = await import('./gemini.js');
for (const link of ['https://www.youtube.com/watch?v=Qps9woUGkvI', 'https://youtu.be/Qps9woUGkvI?t=30', 'https://m.youtube.com/watch?v=Qps9woUGkvI&list=x',
  'https://www.youtube.com/shorts/Qps9woUGkvI', ' https://youtube.com/watch?v=Qps9woUGkvI '])
  assert.equal(youtubeId(link), 'Qps9woUGkvI', link);
for (const bad of ['', 'Qps9woUGkvI', 'https://evil.com/watch?v=Qps9woUGkvI', 'https://notyoutube.com/watch?v=Qps9woUGkvI', 'https://www.youtube.com/watch?v=short', 'javascript:alert(1)'])
  assert.equal(youtubeId(bad), '', bad);

// model ranking: newest first, then Pro > Flash > Flash-Lite; non-text models are left out
const { rankModels } = await import('./gemini.js');
assert.deepEqual(rankModels(['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-2.5-pro', 'gemini-nano-banana-2.1', 'gemini-3.8-live'])
  .map(m => m.name), ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.5-flash']);

// task search: ranks title over steps, every word must match, tolerates a typo, finds Hindi via saved translations
const { searchProcedures } = await import('./db.js');
const addProc = (id, title, steps, created) => db.prepare(`INSERT INTO procedures (id, title, status, stage, data, created) VALUES (?, ?, 'ready', '', ?, ?)`)
  .run(id, title, JSON.stringify({ title, safety_gear: ['Safety glasses'], steps }), created);
addProc('p1', 'Crimping the 6-pin connector', [{ instruction: 'Strip 5 mm of insulation', tools: ['Wire stripper'] }, { instruction: 'Squeeze the crimper until it releases', tools: ['Crimping tool'] }], '2026-01-01');
addProc('p2', 'Soldering a wire to a PCB', [{ instruction: 'Heat the joint and feed solder', tools: ['Soldering iron'] }, { instruction: 'Check the connector pins are straight' }], '2026-01-02');
db.prepare(`INSERT INTO translations (proc_id, lang, data) VALUES ('p2', 'hi', ?)`).run(JSON.stringify({ title: 'पीसीबी पर तार की सोल्डरिंग', steps: [{ instruction: 'जोड़ को गरम करें' }, { instruction: 'पिन सीधे हैं, जाँचें' }] }));
const ids = (q, lang) => searchProcedures(q, lang).map(r => r.id);
assert.deepEqual(ids('connector'), ['p1', 'p2']);               // title match outranks a step match
assert.deepEqual(ids('crimp'), ['p1']);                          // word prefix
assert.deepEqual(ids('solderng'), ['p2']);                       // one-letter typo
assert.deepEqual(ids('soldering crimper'), []);                  // every word must match the same task
assert.deepEqual(ids('सोल्डरिंग'), ['p2']);                       // Hindi, from the saved translation
assert.equal(searchProcedures('solder', 'hi')[0].local, 'पीसीबी पर तार की सोल्डरिंग');
assert.match(searchProcedures('iron')[0].snippet, /^Step 1:/);  // tools are found, snippet names the step
assert.deepEqual(ids(''), ['p2', 'p1']);                         // empty search = newest first

db.prepare(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('r1', 'gone', '=cmd()', 'hi', 'now')`).run();
assert.ok(exportCsv().includes(`"'=cmd()"`)); // spreadsheet formulas in names are neutralised

db.close();
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log('ok');
