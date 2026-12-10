// Smallest check that fails if step tracking, search, records or storage break. Run: npm test
// With DATABASE_URL set it runs against that PostgreSQL database instead of SQLite; point it at an empty, throwaway one.
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ustaad-test-'));
const { applyToolCall, NOT_COACHING, speechOnly } = await import('./coach.js');
assert.equal(speechOnly('<no speech>{pause}'), '');
assert.equal(speechOnly('नमस्ते! <no spe'), 'नमस्ते!');               // a marker split across pieces is held back until it closes
assert.equal(speechOnly('**Step 2** place it [aside] --- now'), 'Step 2 place it now');

// Safety gear first: until a second check of the camera picture confirms the gear is worn, step 1 cannot be confirmed.
const g = { cur: 0, total: 2, gearOk: false };
assert.match(applyToolCall(g, 'next_step', { step_number: 1 }).result, /safety gear/);
assert.equal(g.cur, 0);
g.gearOk = true;
assert.equal(applyToolCall(g, 'next_step', { step_number: 1 }).client.type, 'step');

// ---------- off-task coach replies are caught ----------
for (const bad of ['** 「習慣了寵他，是我最溫柔的堅持。」 **', '**3. 簡約文藝版（適合IG排版、限動文字）**', '안녕하세요', 'Привет', 'مرحبا',
  '**Assessing the image** I am checking step 1', '# Plan\nCall next_step'])
  assert.ok(NOT_COACHING.test(bad), bad);
for (const ok of ['स्वागत है! सबसे पहले अपनी सेफ्टी ग्लासेस पहन लीजिए।', 'சேஃப்டி கிளாசஸ் போட்டுக்கோங்க.', 'సేఫ్టీ గ్లాసెస్ పెట్టుకోండి.',
  'সেফটি গ্লাস পরুন।', 'Tighten the bolt with the spanner, 5 Nm.', 'पायरी पूर्ण झाली, शाब्बास!', 'Café-style 2*3 joint'])
  assert.ok(!NOT_COACHING.test(ok), ok);

// ---------- translations must be in the language's own script ----------
const { ownScriptShare } = await import('./gemini.js');
for (const [t, l] of [['light ko on kaise kare', 'hi'], ['గోడ మీద ఉన్న лайт स्विच কে వెతకండి', 'te'], ['சுவரில் இருக்கும் light switch-ஐ கண்டுபிடிக்கவும்.', 'ta']])
  assert.ok(ownScriptShare({ title: t }, l) < 0.9, `should be rejected: ${t}`);
for (const [t, l] of [['ESD पट्टा और सुरक्षा चश्मा पहनिए, 5 mm', 'hi'], ['சுவரில் இருக்கிற லைட் ஸ்விட்சை கண்டுபிடியுங்கள்.', 'ta'], ['লাইট সুইচটা খুঁজো।', 'bn'], ['Strip 5 mm of insulation', 'en']])
  assert.ok(ownScriptShare({ title: t }, l) >= 0.9, `should pass: ${t}`);
const { skillStatus, exportCsv, exportRobotDemo, db, searchProcedures, putFrame, getFrame, putRunFrame, getRunFrame, frameSteps, deleteProcedure, deleteRun, dashboard, getSetting, setSetting, getProcedure, GUIDED, workerId, rewordStep, stepsAt, stepStats, stepMistakes } = await import('./db.js');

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

// ---------- self-improving steps ----------
// A run with two mistakes on step 1, then the supervisor rewords step 1, then a clean run.
await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started, cur, completed) VALUES ('s1', 'p2', 'Ravi', 'hi', '2026-02-01T00:00:00.000Z', 2, 1)`);
for (const [kind, detail] of [['error', 'incorrect: joint not heated long enough'], ['error', 'incorrect: cold joint'], ['step', '']])
  await db.run(`INSERT INTO events (run_id, t, kind, step, detail) VALUES ('s1', '2026-02-01T00:01:00.000Z', ?, 1, ?)`, kind, detail);
assert.deepEqual((await stepMistakes('p2', 1)).sort(), ['incorrect: cold joint', 'incorrect: joint not heated long enough']);
const oldWording = (await getProcedure('p2')).steps[0].instruction, newWording = 'Heat the joint for 3 seconds, then feed solder';
const rw = await rewordStep('p2', 1, newWording, 'Meena');
assert.equal(rw.version, 2);
assert.deepEqual(rw.langs, ['hi']);                                              // stale translations are reported...
assert.ok(!(await db.get(`SELECT lang FROM translations WHERE proc_id = 'p2'`))); // ...and removed
const p2 = await getProcedure('p2');
assert.equal(p2.steps[0].instruction, newWording);
assert.deepEqual(p2.history.map(h => [h.version, h.step, h.before, h.after, h.by]), [[2, 1, oldWording, newWording, 'Meena']]);
assert.equal((await rewordStep('p2', 1, newWording, 'Asha')).version, 2);        // the same wording again is not a new version
await assert.rejects(rewordStep('p2', 9, 'Anything', 'Meena'));                   // no such step
assert.deepEqual(stepsAt(p2, '2026-02-01T00:00:00.000Z').steps[0].instruction, oldWording); // earlier runs keep the old wording
assert.equal(stepsAt(p2, '2026-02-01T00:00:00.000Z').version, 1);
assert.equal(stepsAt(p2, '2999-01-01T00:00:00.000Z').version, 2);
await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started, cur, completed) VALUES ('s2', 'p2', 'Ravi', 'hi', '2999-01-01T00:00:00.000Z', 2, 1)`);
assert.deepEqual(await stepStats('p2', 1, p2.history[0].at), { before: { runs: 2, errors: 2 }, after: { runs: 1, errors: 0 } }); // r3 and s1, then s2
const ps = (await dashboard()).problemSteps.find(x => x.procId === 'p2' && x.step === 1);
assert.equal(ps.change.by, 'Meena');
assert.deepEqual(ps.stats.after, { runs: 1, errors: 0 });
const s1demo = (await exportRobotDemo()).demonstrations.find(x => x.run_id === 's1');
assert.equal(s1demo.procedure_version, 1);                                         // the robot data records the wording that was coached
assert.equal(s1demo.trajectory_steps[0].instruction, oldWording);

await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('r1', 'gone', '=cmd()', 'hi', 'now')`);
assert.ok((await exportCsv()).includes(`"'=cmd()"`)); // spreadsheet formulas in names are neutralised

// Deleting a run takes its step log with it.
assert.equal(await deleteRun('r3'), 1);
assert.ok(!(await db.get(`SELECT run_id FROM events WHERE run_id = 'r3'`)));
assert.equal(await deleteRun('r3'), 0); // a second delete finds nothing

// ---------- the coach keeps watching after Gemini reconnects mid-sentence ----------
// Gemini Live is stubbed: the coach starts talking, the connection drops before the turn ends, and the server reconnects.
// The camera checks must come back, or a coach that is not spoken to goes silent for the rest of the run.
const { Live } = await import('@google/genai');
const { handleCoach } = await import('./coach.js');
process.env.GEMINI_API_KEY ||= 'test'; process.env.NUDGE_SECONDS = '1';
const sessions = [];
Live.prototype.connect = async ({ callbacks }) => { const s = { callbacks, sent: [], answers: [], sendRealtimeInput: m => s.sent.push(m.text || ''), sendToolResponse: r => s.answers.push(r), close() {} }; sessions.push(s); return s; };
await db.run(`INSERT INTO runs (id, proc_id, worker, lang, started) VALUES ('c1', 'p2', 'Asha', 'hi', 'now')`);
const on = {}, phone = { readyState: 1, send() {}, close() {}, on: (e, f) => { on[e] = f; } };
await handleCoach(phone, 'c1'); await new Promise(r => setTimeout(r, 100));
sessions[0].callbacks.onmessage({ serverContent: { modelTurn: { parts: [] } } }); // the coach starts a sentence...
sessions[0].callbacks.onclose({});                                                   // ...and the connection drops
await new Promise(r => setTimeout(r, 2500));
assert.equal(sessions.length, 2);
assert.ok(sessions[1].sent.some(t => t.startsWith('[camera check')), 'camera checks resume after a reconnect');
// Gemini Live waits for every function answer before it says or hears anything more, so an answer must never wait on
// the database: with the database hanging, then failing, the coach still gets its answers straight away.
const dbRun = db.run, call = (id, name, args) => sessions[1].callbacks.onmessage({ toolCall: { functionCalls: [{ id, name, args }] } });
db.run = () => new Promise(() => {});
call('a1', 'flag_error', { step_number: 1, kind: 'incorrect', detail: 'loose' });
db.run = () => Promise.reject(new Error('database down'));
call('a2', 'flag_error', { step_number: 1, kind: 'incorrect', detail: 'loose' });
await new Promise(r => setTimeout(r, 300));
db.run = dbRun;
assert.deepEqual(sessions[1].answers.map(a => a.functionResponses[0].id), ['a1', 'a2']);
// The trainee only says they wear the gear: with no camera picture checked, the coach can't start step 1.
call('a3', 'next_step', { step_number: 1, seen: 'helmet' });
call('a4', 'confirm_safety_gear', { seen: 'helmet' });
await new Promise(r => setTimeout(r, 300));
const said = id => sessions[1].answers.find(a => a.functionResponses[0].id === id).functionResponses[0].response.result;
assert.match(said('a3'), /safety gear has not been confirmed/);
assert.match(said('a4'), /^Not confirmed/);
on.close(); await new Promise(r => setTimeout(r, 100));

await db.close();
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
console.log(`ok (${db.kind})`);
