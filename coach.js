// The live coach: bridges one phone (WebSocket) to one Gemini Live session and turns the model's function calls into logged data.
import { Modality, Type } from '@google/genai';
import { ai, liveModel, LANGS } from './gemini.js';
import { db, getProcedure, logEvent, now } from './db.js';

const stepNo = { type: Type.INTEGER, description: 'Step number, starting at 1' };
const tools = [{ functionDeclarations: [
  { name: 'next_step', description: 'Call once you have SEEN on camera that the trainee finished the current step correctly.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo }, required: ['step_number'] } },
  { name: 'flag_error', description: 'Call whenever the trainee skips a step, works out of order, does a step wrong, lacks safety gear, or you cannot see the work.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo,
      kind: { type: Type.STRING, enum: ['skipped', 'wrong_order', 'incorrect', 'safety_gear', 'cannot_see'] },
      detail: { type: Type.STRING, description: 'One short English sentence saying what went wrong' } }, required: ['step_number', 'kind', 'detail'] } },
  { name: 'show_card', description: 'Show the picture card of a step on the trainee\'s screen, for example when they ask about it.',
    parameters: { type: Type.OBJECT, properties: { step_number: stepNo }, required: ['step_number'] } },
] }];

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
- Compare what you see with "done_right_looks_like". Only when you SEE the step done right, say so briefly and call next_step.
- If they skip a step, work out of order, do it wrong or lack safety gear: stop them at once, explain kindly what to fix, and call flag_error.
- If you cannot see the work clearly, ask them to move it in front of the camera and call flag_error with kind cannot_see. Never guess.
- Give a step's safety warning before they start that step.
- Answer their questions about the task in a sentence or two. If they ask about a step, you may call show_card.
- Messages marked [camera check] come from the app, not the trainee. Never mention them. If there is nothing new to say, stay completely silent.
- You do not certify anyone. When all steps are done, congratulate them and say a supervisor will sign off.`;
}

export function handleCoach(ws, runId) {
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  const p = run && getProcedure(run.proc_id);
  if (!p || p.status !== 'ready' || run.ended) return ws.close(4004, 'Unknown or finished run');

  const state = { cur: run.cur, total: p.steps.length };
  let session, handle, generation = 0, closed = false, fails = 0, greeted = false, quietSince = Date.now(), speaking = false;

  // A Live model only answers when it hears speech; it will not react to the camera alone. So when nobody has
  // spoken for a while, ask it to look. NUDGE_SECONDS is the tuning knob: lower reacts faster and costs more.
  const NUDGE_MS = (+process.env.NUDGE_SECONDS || 6) * 1000;
  const nudge = setInterval(() => {
    if (!session || speaking || state.cur >= state.total || Date.now() - quietSince < NUDGE_MS) return;
    quietSince = Date.now();
    session.sendRealtimeInput({ text: `[camera check, not the trainee speaking] Look at the newest camera pictures. If step ${state.cur + 1} is now done right, call next_step and give the next instruction. ` +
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
    if (sc?.outputTranscription?.text) send({ type: 'caption', text: sc.outputTranscription.text });
    if (sc?.inputTranscription?.text) send({ type: 'heard', text: sc.inputTranscription.text });
    if (sc?.turnComplete) send({ type: 'turn' });
    if (m.toolCall?.functionCalls?.length) {
      const functionResponses = m.toolCall.functionCalls.map(fc => {
        const r = applyToolCall(state, fc.name, fc.args);
        if (r.event) logEvent(runId, r.event.kind, r.event.step, r.event.detail);
        if (r.event?.kind === 'step') db.prepare('UPDATE runs SET cur = ?, completed = ? WHERE id = ?').run(state.cur, +(state.cur === state.total), runId);
        if (r.client) send(r.client);
        return { id: fc.id, name: fc.name, response: { result: r.result } };
      });
      session?.sendToolResponse({ functionResponses });
    }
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
            if (++fails > 4) { send({ type: 'fatal', text: `The coach lost its connection to Gemini. ${e?.reason || ''}`.trim() }); return ws.close(); }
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
      send({ type: 'fatal', text: e.message });
      ws.close();
    }
  }

  ws.on('message', (data, isBinary) => {
    if (!session) return;
    try {
      if (isBinary) return session.sendRealtimeInput({ audio: { data: data.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
      const msg = JSON.parse(data.toString());
      if (msg.type === 'frame' && typeof msg.data === 'string') session.sendRealtimeInput({ video: { data: msg.data, mimeType: 'image/jpeg' } });
    } catch (e) { console.error('Coach relay error:', e.message); }
  });

  ws.on('close', () => {
    closed = true;
    clearInterval(nudge);
    session?.close();
    db.prepare('UPDATE runs SET ended = ?, cur = ?, completed = ? WHERE id = ?').run(now(), state.cur, +(state.cur === state.total), runId);
  });
  ws.on('error', () => ws.close());

  connect();
}
