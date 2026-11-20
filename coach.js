// The live coach: bridges one phone (WebSocket) to one Gemini Live session and turns the model's function calls into logged data.
import { Modality, Type } from '@google/genai';
import { ai, hasKey, liveModel, LANGS, verifyStep } from './gemini.js';
import { db, getProcedure, logEvent, now, GUIDED, putRunFrame } from './db.js';

const stepNo = { type: Type.INTEGER, description: 'Step number, starting at 1' };
const tools = [{ functionDeclarations: [
  { name: 'next_step', description: 'Call once you have SEEN on camera that the trainee finished the current step correctly. A second checker then looks at the same picture; the step only counts if the result says Confirmed.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo,
      seen: { type: Type.STRING, description: 'What you see in the newest camera picture that proves this step is done right' } }, required: ['step_number', 'seen'] } },
  { name: 'flag_error', description: 'Call whenever the trainee skips a step, works out of order, does a step wrong, lacks safety gear, or you cannot see the work.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo,
      kind: { type: Type.STRING, enum: ['skipped', 'wrong_order', 'incorrect', 'safety_gear', 'cannot_see'] },
      detail: { type: Type.STRING, description: 'One short English sentence saying what went wrong' } }, required: ['step_number', 'kind', 'detail'] } },
  { name: 'show_card', description: 'Show the picture card of a step on the trainee\'s screen, for example when they ask about it.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo }, required: ['step_number'] } },
] }];

// Dispatches station signal (Andon advisory hold / confirmed) to connected listeners and optional plant PLC webhook
export const stationListeners = new Set();
export function notifyStationSignal(signal) {
  const payload = { ...signal, t: now() };
  for (const fn of stationListeners) try { fn(payload); } catch {}
  const hookUrl = process.env.ADVISORY_HOLD_WEBHOOK || '';
  if (hookUrl && payload.status === 'hold') {
    fetch(hookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      .catch(e => console.warn('Advisory hold webhook error:', e.message));
  }
}

// Decides what a function call from the model does. Steps can only be confirmed one at a time, in order,
// so the model cannot wave a trainee past a step it never checked.
export function applyToolCall(state, name, args = {}) {
  const n = Number(args.step_number), on = state.cur + 1, valid = Number.isInteger(n) && n >= 1 && n <= state.total;
  if (!valid) return { result: `Invalid step_number. Steps run from 1 to ${state.total}. The current step is ${Math.min(on, state.total)}.` };
  if (name === 'next_step') {
    if (n <= state.cur) return { result: `Step ${n} was already confirmed. The current step is ${on}.` };
    if (n > on) return { result: `Not accepted. Step ${on} has not been confirmed yet. Check step ${on} first. Never skip a step.` };
    state.cur = n;
    const done = state.cur === state.total;
    return { event: { kind: 'step', step: n }, client: done ? { type: 'complete', cur: n } : { type: 'step', cur: n },
      result: done ? 'All steps are confirmed. Congratulate the trainee, tell them a supervisor will sign off, and say goodbye.' : `Confirmed. Now coach step ${n + 1}.` };
  }
  if (name === 'flag_error' && args.kind === 'cannot_see') // the camera's fault, not the trainee's: logged, but never counted as a mistake
    return { event: { kind: 'note', step: n, detail: `cannot_see: ${args.detail || ''}` }, result: `Noted. Ask the trainee to show the work, then check step ${on} again.` };
  if (name === 'flag_error') {
    return { event: { kind: 'error', step: n, detail: `${args.kind}: ${args.detail || ''}` }, client: { type: 'error', step: n, kind: args.kind, detail: args.detail || '' },
      result: `Logged. Stay on step ${on} until you see it done right.` };
  }
  if (name === 'show_card') return { client: { type: 'card', step: n }, result: 'Card shown.' };
  return { result: 'Unknown function.' };
}

function systemPrompt(p, lang, cur) {
  const steps = p.steps.map((s, i) => ({ step: i + 1, instruction: s.instruction, tools: s.tools, quality_check: s.quality_check, safety_warning: s.safety_warning, done_right_looks_like: s.what_it_looks_like }));
  return `You are Ustaad, a patient, warm senior factory worker coaching a new trainee through a task, live, at their workstation.
Speak ONLY ${LANGS[lang]}, the way people speak on an Indian shop floor: short, simple sentences, one instruction at a time. Tool names may stay in English.
You see the trainee's work through a phone camera on a stand, about one picture a second, and you hear them. Their hands are busy, so they talk to you.

TASK: ${p.title}
SAFETY GEAR REQUIRED: ${p.safety_gear?.join(', ') || 'none listed'}
STEPS: ${JSON.stringify(steps)}

HOW TO COACH
- ${cur ? `The trainee has already finished steps 1 to ${cur}. Carry on from step ${cur + 1}.` : 'Greet the trainee in one sentence, check on camera that they wear the safety gear, then begin step 1.'}
- Say what to do for the current step, then watch. Do not talk while they work unless something is wrong or they ask.
- Compare what you see with "done_right_looks_like". Only when the newest picture clearly shows the step done right on the real work, call next_step and say what you see.
- A second checker looks at the same picture. Wait for next_step to answer "Confirmed" before you praise the step or give the next one. If it answers "Not confirmed", the step is NOT done: kindly tell the trainee what you need to see, then check again.
- If the picture shows something unrelated to the task, the step is not done. Never confirm a step from what the trainee says alone.
- If they skip a step, work out of order, do it wrong or lack safety gear: stop them at once, explain kindly what to fix, and call flag_error.
- If you cannot see the work clearly, ask them to move it in front of the camera and call flag_error with kind cannot_see. Never guess.
- Give a step's safety warning before they start that step.
- Answer their questions about the task in a sentence or two. If they ask about a step, you may call show_card.
- Everything you say is spoken aloud to the trainee, so never say stage directions, notes in brackets, or symbols like "---".
- Messages marked [camera check] come from the app, not the trainee. Never mention them. If there is nothing new to say, stay completely silent.
- You do not certify anyone. When all steps are done, congratulate them and say a supervisor will sign off.`;
}

export async function handleCoach(ws, runId) {
  const run = await db.get('SELECT * FROM runs WHERE id = ?', runId);
  const p = run && await getProcedure(run.proc_id);
  if (!p || p.status !== 'ready' || run.ended) return ws.close(4004, 'Unknown or finished run');

  const state = { cur: run.cur, total: p.steps.length };
  let lastFrame = '', lastFrameAt = 0, lastCheckAt = 0; // newest camera picture, for the second check
  let session, handle, generation = 0, closed = false, fails = 0, greeted = false, quietSince = Date.now(), speaking = false;

  // A Live model only answers when it hears speech; it will not react to the camera alone. So when nobody has
  // spoken for a while, ask it to look. NUDGE_SECONDS is the tuning knob: lower reacts faster and costs more.
  const NUDGE_MS = (+process.env.NUDGE_SECONDS || 6) * 1000;
  const nudge = setInterval(() => {
    if (!session || speaking || state.cur >= state.total || Date.now() - quietSince < NUDGE_MS) return;
    quietSince = Date.now();
    session.sendRealtimeInput({ text: `[camera check, not the trainee speaking] Look at the newest camera picture. Only if it clearly shows step ${state.cur + 1} finished on the real work, call next_step. ` +
      'If you see a mistake or missing safety gear, call flag_error and correct it. If the trainee is still working, or nothing has changed, say nothing at all.' });
  }, 1000);
  const send = o => ws.readyState === 1 && ws.send(JSON.stringify(o));

  function onMessage(m) {
    fails = 0;
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) handle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) session?.close(); // Gemini is about to drop the connection; onclose reconnects with the handle
    const sc = m.serverContent;
    if (sc?.modelTurn) speaking = true;
    if (sc?.turnComplete || sc?.interrupted) { speaking = false; quietSince = Date.now(); }
    if (sc?.inputTranscription?.text) quietSince = Date.now();
    for (const part of sc?.modelTurn?.parts ?? []) if (part.inlineData?.data && ws.readyState === 1) ws.send(Buffer.from(part.inlineData.data, 'base64'));
    if (sc?.interrupted) send({ type: 'interrupted' });
    // The model sometimes transcribes silence as "<no speech>{pause}" or writes "---"; trainees should never see those.
    const said = sc?.outputTranscription?.text?.replace(/<[^>]*>|\{[^}]*\}|-{3,}/g, '');
    if (said?.trim()) send({ type: 'caption', text: said });
    if (sc?.inputTranscription?.text) send({ type: 'heard', text: sc.inputTranscription.text });
    if (sc?.turnComplete) send({ type: 'turn' });
    if (m.toolCall?.functionCalls?.length) handleCalls(m.toolCall.functionCalls).catch(e => console.error('Tool call failed:', e.message));
  }

  // Before a step counts, a second model must agree the newest camera picture shows it done (see verifyStep).
  async function checkStep(i) {
    if (!lastFrame || Date.now() - lastFrameAt > 5000)
      return 'Not confirmed: there is no recent camera picture. Ask the trainee to hold the work in front of the camera.';
    if (Date.now() - lastCheckAt < 3000) return 'Not confirmed yet: a check just ran. Wait a moment, then look again.';
    lastCheckAt = Date.now();
    const v = await verifyStep(p.steps[i], lastFrame);
    console.log(`run ${runId.slice(0, 8)} step ${i + 1} check by ${v.model || 'none'}: ${v.done ? 'yes' : 'no'}, ${v.reason}`);
    if (v.done) {
      if (lastFrame) putRunFrame(runId, i + 1, Buffer.from(lastFrame, 'base64')).catch(e => console.warn('Could not save confirmed run frame:', e.message));
      return '';
    }
    return v.busy ? 'Not confirmed: the picture could not be double-checked just now. Ask the trainee to keep the finished work steady in front of the camera, then check again.'
      : `Not confirmed. The second check of the camera picture says: ${v.reason} Do not tell the trainee this step is done. Kindly say what you need to see, then check again.`;
  }

  // One step confirmation or mistake, from the model or (in guided mode) from the trainee's tap: logged and sent to the phone.
  async function apply(name, args) {
    const r = applyToolCall(state, name, args);
    if (r.event) await logEvent(runId, r.event.kind, r.event.step, r.event.detail);
    if (r.event?.kind === 'step') {
      await db.run('UPDATE runs SET cur = ?, completed = ? WHERE id = ?', state.cur, +(state.cur === state.total), runId);
      notifyStationSignal({ runId, procId: p.id, taskTitle: p.title, worker: run.worker, step: state.cur, total: state.total, status: state.cur === state.total ? 'completed' : 'step_confirmed' });
    } else if (r.event?.kind === 'error') {
      notifyStationSignal({ runId, procId: p.id, taskTitle: p.title, worker: run.worker, step: r.event.step, total: state.total, status: 'hold', reason: r.event.detail });
    }
    if (r.client) send(r.client);
    return r.result;
  }

  async function handleCalls(calls) {
    const functionResponses = [];
    for (const fc of calls) {
      const isNext = fc.name === 'next_step' && Number(fc.args?.step_number) === state.cur + 1;
      const result = (isNext && await checkStep(state.cur)) || await apply(fc.name, fc.args);
      functionResponses.push({ id: fc.id, name: fc.name, response: { result } });
    }
    if (!closed) session?.sendToolResponse({ functionResponses });
  }

  // Guided mode: when Gemini Live can't be reached (or COACH_OFFLINE=1), the phone reads each step aloud itself and the
  // trainee taps "done" or "mistake". Steps still go in order and every tap is logged, but the run is marked as guided,
  // because no camera check confirmed the work.
  let guided = false;
  function startGuided(why) {
    if (guided || closed) return;
    guided = true; generation++; clearInterval(nudge);
    session?.close(); session = null;
    console.log(`run ${runId.slice(0, 8)} switched to guided mode: ${why}`);
    logEvent(runId, 'note', state.cur + 1, `${GUIDED}: steps confirmed by the trainee, not the camera (${why})`).catch(() => {});
    send({ type: 'guided', cur: state.cur });
  }
  function tap(msg) {
    if (msg.type !== 'tap' || !['next_step', 'flag_error'].includes(msg.name) || state.cur >= state.total) return;
    apply(msg.name, { step_number: state.cur + 1, kind: 'incorrect', detail: 'marked by the trainee in guided mode' })
      .catch(e => console.error('Guided tap failed:', e.message));
  }

  async function connect() {
    if (closed) return;
    const gen = ++generation;
    try {
      const model = await liveModel();
      const s = await ai().live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: systemPrompt(p, run.lang, state.cur),
          tools,
          outputAudioTranscription: {},
          inputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} }, // lets a run last longer than the short audio+video session limit
          sessionResumption: handle ? { handle } : {},
        },
        callbacks: {
          onmessage: m => { if (gen === generation && !closed) onMessage(m); },
          onerror: e => console.error('Gemini Live error:', e.message || e),
          onclose: e => {
            if (gen !== generation || closed) return;
            session = null;
            if (++fails > 4) return startGuided(`lost the connection to Gemini ${e?.reason || ''}`.trim());
            send({ type: 'status', text: 'reconnecting' });
            setTimeout(connect, 600 * fails);
          },
        },
      });
      if (closed || gen !== generation) return s.close();
      session = s;
      send({ type: 'ready', model, cur: state.cur });
      s.sendRealtimeInput({ text: greeted ? 'The connection dropped for a moment. Carry on from where we were.' : 'I am at the workstation and ready. Please start.' });
      greeted = true;
    } catch (e) {
      console.error('Coach connect failed:', e.message);
      startGuided(`could not connect to Gemini: ${e.message}`);
    }
  }

  ws.on('message', (data, isBinary) => {
    try {
      if (guided) return isBinary || tap(JSON.parse(data.toString()));
      if (!session) return;
      if (isBinary) return session.sendRealtimeInput({ audio: { data: data.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
      const msg = JSON.parse(data.toString());
      if (msg.type === 'frame' && typeof msg.data === 'string') {
        lastFrame = msg.data; lastFrameAt = Date.now();
        session.sendRealtimeInput({ video: { data: msg.data, mimeType: 'image/jpeg' } });
      }
    } catch (e) { console.error('Coach relay error:', e.message); }
  });

  ws.on('close', () => {
    closed = true;
    clearInterval(nudge);
    session?.close();
    db.run('UPDATE runs SET ended = ?, cur = ?, completed = ? WHERE id = ?', now(), state.cur, +(state.cur === state.total), runId)
      .catch(e => console.error('Could not save the end of run', runId, e.message));
  });
  ws.on('error', () => ws.close());

  if (process.env.COACH_OFFLINE === '1' || !hasKey()) startGuided(hasKey() ? 'COACH_OFFLINE is on' : 'no Gemini API key');
  else connect();
}
