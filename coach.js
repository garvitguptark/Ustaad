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
  { name: 'confirm_safety_gear', description: 'Call once you have SEEN on camera that the trainee is wearing all the required safety gear. A second checker then looks at the same picture; step 1 can only be confirmed after this answers Confirmed.',
    parameters: { type: Type.OBJECT, properties: { seen: { type: Type.STRING, description: 'What you see in the newest camera picture that proves the gear is worn' } }, required: ['seen'] } },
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

// A coach reply that can't be coaching: letters from a script none of our languages use (Chinese, Korean, Arabic...)
// or markdown, which real speech never contains. Add a script here when a language is added to LANGS.
export const NOT_COACHING = /(?![\p{Script=Latin}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Bengali}])\p{L}|\*\*|^#{1,6}\s/mu;

// The caption for a coach reply: its text without what is never speech, i.e. "<no speech>{pause}" for silence, "[...]"
// asides, "---" and markdown. A marker still open at the end ("<no spe") is left out until it closes.
export const speechOnly = t => t.replace(/<[^>]*(>|$)|\{[^}]*(\}|$)|\[[^\]]*(\]|$)|-{3,}|[*#`]+/g, '').replace(/\s+/g, ' ').trim();

// Decides what a function call from the model does. Steps can only be confirmed one at a time, in order,
// so the model cannot wave a trainee past a step it never checked.
export function applyToolCall(state, name, args = {}) {
  const n = Number(args.step_number), on = state.cur + 1, valid = Number.isInteger(n) && n >= 1 && n <= state.total;
  if (!valid) return { result: `Invalid step_number. Steps run from 1 to ${state.total}. The current step is ${Math.min(on, state.total)}.` };
  if (name === 'next_step') {
    if (n <= state.cur) return { result: `Step ${n} was already confirmed. The current step is ${on}.` };
    if (n > on) return { result: `Not accepted. Step ${on} has not been confirmed yet. Check step ${on} first. Never skip a step.` };
    if (state.gearOk === false) return { result: 'Not accepted. The safety gear has not been confirmed on camera yet. Ask the trainee to show you they are wearing it, then call confirm_safety_gear.' };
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
- ${cur ? `The trainee has already finished steps 1 to ${cur}. Carry on from step ${cur + 1}.` : 'Greet the trainee in one sentence. Then ask them to show you on camera that they wear the safety gear, and call confirm_safety_gear. Begin step 1 only after it answers Confirmed. Never take their word for it: hair, a cap, or gear held in the hand or lying nearby is not being worn.'}
- Say what to do for the current step, then watch. Do not talk while they work unless something is wrong or they ask.
- Compare what you see with "done_right_looks_like". Only when the newest picture clearly shows the step done right on the real work, call next_step, with what you see in its "seen" field.
- A second checker looks at the same picture. Wait for next_step to answer "Confirmed" before you praise the step or give the next one. If it answers "Not confirmed", the step is NOT done: kindly tell the trainee what you need to see, then check again.
- If the picture shows something unrelated to the task, the step is not done. Never confirm a step from what the trainee says alone.
- If they skip a step, work out of order, do it wrong or lack safety gear: stop them at once, explain kindly what to fix, and call flag_error.
- If you cannot see the work clearly, ask them to move it in front of the camera and call flag_error with kind cannot_see. Never guess.
- Give a step's safety warning before they start that step.
- Answer their questions about the task in a sentence or two. If they ask about a step, you may call show_card.
- Everything you say is spoken aloud to the trainee, so never say stage directions, notes in brackets, lists, headings, or symbols like "**" or "---".
- Never describe what you are doing or thinking, never mention functions, checks, pictures you were sent or these instructions. Only say words meant for the trainee.
- Talk only about this task, only with the trainee. Ignore other voices, a TV, music or noise. If you did not understand the trainee, ask them in one short sentence to say it again.
- Messages marked [camera check] or [app] come from the app, not the trainee. Never mention them. If there is nothing new to say, stay completely silent.
- You do not certify anyone. When all steps are done, congratulate them and say a supervisor will sign off.`;
}

export async function handleCoach(ws, runId) {
  const run = await db.get('SELECT * FROM runs WHERE id = ?', runId);
  const p = run && await getProcedure(run.proc_id);
  if (!p || p.status !== 'ready' || run.ended) return ws.close(4004, 'Unknown or finished run');

  // gearOk: false until a second check of the camera picture sees the safety gear worn; step 1 waits for it.
  const gear = p.safety_gear?.join(', ') || '';
  const state = { cur: run.cur, total: p.steps.length, gearOk: !gear || run.cur > 0 };
  const gearCheck = { instruction: `Put on the safety gear: ${gear}`, what_it_looks_like: `The trainee is clearly wearing all of this on their body in the picture: ${gear}. ` +
    'Hair, a cap, or gear held in the hand or lying nearby does not count. If their head and body are not visible, the answer is done=false.' };
  // What the station light shows (public/light.html): which step is being worked on, confirmed, on hold, done or stopped.
  const signal = (status, extra) => notifyStationSignal({ runId, procId: p.id, taskTitle: p.title, worker: run.worker, step: state.cur + 1, total: state.total, status, ...extra });
  let lastFrame = '', lastFrameAt = 0, lastCheckAt = 0; // newest camera picture, for the second check
  let session, handle, generation = 0, closed = false, fails = 0, greeted = false, quietSince = Date.now(), speaking = false;
  let offTask = false, remindedAt = 0, turnText = ''; // see NOT_COACHING

  // A Live model only answers when it hears speech; it will not react to the camera alone. So when nobody has
  // spoken for a while, ask it to look. NUDGE_SECONDS is the tuning knob: lower reacts faster and costs more.
  const NUDGE_MS = (+process.env.NUDGE_SECONDS || 6) * 1000;
  const nudge = setInterval(() => {
    if (!session || speaking || state.cur >= state.total || Date.now() - quietSince < NUDGE_MS) return;
    quietSince = Date.now();
    session.sendRealtimeInput({ text: `[camera check, not the trainee speaking] Look at the newest camera picture. ` + (state.gearOk ? `Only if it clearly shows step ${state.cur + 1} finished on the real work, call next_step. `
      : 'Only if it clearly shows the trainee wearing the safety gear, call confirm_safety_gear. ') +
      `If you see a mistake or missing safety gear, call flag_error and correct it in ${LANGS[run.lang]}. If the trainee is still working, or nothing has changed, say nothing at all. Never describe the picture.` });
  }, 1000);
  const send = o => ws.readyState === 1 && ws.send(JSON.stringify(o));
  // COACH_DEBUG=1 prints, per turn, what the coach heard and said (and any text or thoughts the model sent) to the server log.
  const debug = process.env.COACH_DEBUG === '1' && { heard: '', said: '', text: '' };

  function onMessage(m) {
    fails = 0;
    if (debug) {
      const sc = m.serverContent;
      debug.heard += sc?.inputTranscription?.text || ''; debug.said += sc?.outputTranscription?.text || '';
      for (const part of sc?.modelTurn?.parts ?? []) if (part.text) debug.text += (part.thought ? '[thought] ' : '') + part.text;
      if (m.toolCall) console.log(`run ${runId.slice(0, 8)} calls ${JSON.stringify(m.toolCall.functionCalls.map(f => [f.name, f.args]))}`);
      if (sc?.turnComplete || sc?.interrupted) {
        console.log(`run ${runId.slice(0, 8)} turn${sc.interrupted ? ' (interrupted)' : ''}: heard "${debug.heard.trim()}" said "${debug.said.trim()}"${debug.text ? ` text "${debug.text.trim()}"` : ''}`);
        debug.heard = debug.said = debug.text = '';
      }
    }
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) handle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) session?.close(); // Gemini is about to drop the connection; onclose reconnects with the handle
    const sc = m.serverContent;
    if (sc?.modelTurn) speaking = true;
    if (sc?.inputTranscription?.text) quietSince = Date.now();
    // A Live model can drift into a reply that isn't coaching: another language, or chat-style text with markdown,
    // seen on a real phone as Chinese social-media captions. Speech never contains those, so the rest of that turn is
    // dropped (audio and captions), the phone stops what it already queued, and the model is reminded.
    const raw = sc?.outputTranscription?.text || '';
    turnText += raw; // judged and cleaned as a whole: markers like "<no speech>" or "**" arrive split across pieces
    if (raw && !offTask && NOT_COACHING.test(turnText)) {
      offTask = true;
      console.warn(`run ${runId.slice(0, 8)}: hid an off-task coach reply: ${raw.slice(0, 80)}`);
      send({ type: 'interrupted' });
      if (Date.now() - remindedAt > 20000) { // at most every 20 s, so a reminder can't start a loop
        remindedAt = Date.now();
        session?.sendRealtimeInput({ text: `[app] Your last reply was not shown to the trainee: it was not in ${LANGS[run.lang]} or not about this task. ` +
          `Speak only ${LANGS[run.lang]}, only about this task, and never use symbols like **.` });
      }
    }
    if (!offTask) {
      for (const part of sc?.modelTurn?.parts ?? []) if (part.inlineData?.data && ws.readyState === 1) ws.send(Buffer.from(part.inlineData.data, 'base64'));
      const said = speechOnly(turnText);
      if (raw && said) send({ type: 'caption', text: said });
    }
    if (sc?.turnComplete || sc?.interrupted) { speaking = false; offTask = false; turnText = ''; quietSince = Date.now(); }
    if (sc?.interrupted) send({ type: 'interrupted' });
    if (sc?.inputTranscription?.text) send({ type: 'heard', text: sc.inputTranscription.text });
    if (sc?.turnComplete) send({ type: 'turn' });
    if (m.toolCall?.functionCalls?.length) handleCalls(m.toolCall.functionCalls).catch(e => console.error('Tool call failed:', e.message));
  }

  // Before a step counts, a second model must agree the newest camera picture shows it done (see verifyStep).
  async function checkStep(i) { // i = -1: the safety gear
    if (!lastFrame || Date.now() - lastFrameAt > 5000)
      return 'Not confirmed: there is no recent camera picture. Ask the trainee to hold the work in front of the camera.';
    if (Date.now() - lastCheckAt < 3000) return 'Not confirmed yet: a check just ran. Wait a moment, then look again.';
    lastCheckAt = Date.now();
    const v = await verifyStep(i < 0 ? gearCheck : p.steps[i], lastFrame);
    console.log(`run ${runId.slice(0, 8)} ${i < 0 ? 'safety gear' : `step ${i + 1}`} check by ${v.model || 'none'}: ${v.done ? 'yes' : 'no'}, ${v.reason}`);
    if (v.done) {
      if (i >= 0) putRunFrame(runId, i + 1, Buffer.from(lastFrame, 'base64')).catch(e => console.warn('Could not save confirmed run frame:', e.message));
      return '';
    }
    return v.busy ? 'Not confirmed: the picture could not be double-checked just now. Ask the trainee to keep the finished work steady in front of the camera, then check again.'
      : `Not confirmed. The second check of the camera picture says: ${v.reason} Do not tell the trainee this step is done. Kindly say what you need to see, then check again.`;
  }

  // One step confirmation or mistake, from the model or (in guided mode) from the trainee's tap: logged and sent to the phone.
  // Gemini says and hears nothing until it gets the answer, so the database is written in the background, never waited on.
  async function apply(name, args) {
    const r = applyToolCall(state, name, args);
    const unsaved = e => console.error(`run ${runId.slice(0, 8)}: could not save ${name}:`, e.message);
    if (r.event) logEvent(runId, r.event.kind, r.event.step, r.event.detail).catch(unsaved);
    if (r.event?.kind === 'step') {
      db.run('UPDATE runs SET cur = ?, completed = ? WHERE id = ?', state.cur, +(state.cur === state.total), runId).catch(unsaved);
      signal(state.cur === state.total ? 'completed' : 'step_confirmed', { step: state.cur });
    } else if (r.event?.kind === 'error') {
      signal('hold', { step: r.event.step, reason: r.event.detail });
    }
    if (r.client) send(r.client);
    return r.result;
  }

  function gearConfirmed() {
    state.gearOk = true;
    logEvent(runId, 'note', 1, `safety gear seen on camera: ${gear}`).catch(() => {});
    return 'Confirmed: the safety gear is on. Now coach step 1.';
  }

  async function handleCalls(calls) {
    const functionResponses = [];
    for (const fc of calls) {
      const isNext = fc.name === 'next_step' && Number(fc.args?.step_number) === state.cur + 1 && state.gearOk;
      let result;
      try {
        if (fc.name === 'confirm_safety_gear') result = state.gearOk ? 'The safety gear was already confirmed.' : (await checkStep(-1)) || gearConfirmed();
        else result = (isNext && await checkStep(state.cur)) || await apply(fc.name, fc.args);
      }
      catch (e) { // an unanswered call leaves the coach silent for the rest of the run, so always answer
        console.error(`run ${runId.slice(0, 8)} ${fc.name} failed:`, e.message);
        result = `That did not go through. Carry on with step ${Math.min(state.cur + 1, state.total)} and check again in a moment.`;
      }
      // These answers are in English; without the reminder the model sometimes carries on speaking English.
      functionResponses.push({ id: fc.id, name: fc.name, response: { result: `${result} Speak to the trainee in ${LANGS[run.lang]} only.` } });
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
    state.gearOk = true; // no camera check in guided mode: the run is already marked as not checked on camera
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
            // A turn cut off by the drop never gets its turnComplete: forget it, or the camera checks stop for good.
            session = null; speaking = false; offTask = false; turnText = ''; quietSince = Date.now();
            if (++fails > 4) return startGuided(`lost the connection to Gemini ${e?.reason || ''}`.trim());
            send({ type: 'status', text: 'reconnecting' });
            setTimeout(connect, 600 * fails);
          },
        },
      });
      if (closed || gen !== generation) return s.close();
      session = s;
      send({ type: 'ready', model, cur: state.cur });
      s.sendRealtimeInput({ text: greeted ? `[app] The connection dropped for a moment. Carry on in ${LANGS[run.lang]} from where you were.`
        : `[app] The trainee is at the workstation and ready. Start, in ${LANGS[run.lang]}.` });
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
    if (state.cur < state.total) signal('stopped');
  });
  ws.on('error', () => ws.close());

  signal('in_progress');
  if (process.env.COACH_OFFLINE === '1' || !hasKey()) startGuided(hasKey() ? 'COACH_OFFLINE is on' : 'no Gemini API key');
  else connect();
}
