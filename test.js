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

db.prepare(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('r1', 'gone', '=cmd()', 'hi', 'now')`).run();
assert.ok(exportCsv().includes(`"'=cmd()"`)); // spreadsheet formulas in names are neutralised

db.close();
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log('ok');
