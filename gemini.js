// Everything that talks to Gemini over plain request/response: procedure writing, translation, model listing.
import { GoogleGenAI, Type, createUserContent, createPartFromUri, createPartFromBase64 } from '@google/genai';
import { getSetting } from './db.js';

export const LANGS = { en: 'English', hi: 'Hindi', ta: 'Tamil', mr: 'Marathi', te: 'Telugu', bn: 'Bengali' };

export const hasKey = () => !!process.env.GEMINI_API_KEY;
export function ai() {
  if (!hasKey()) throw new Error('No Gemini API key. Add GEMINI_API_KEY to the .env file and restart the server.');
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1beta' } }); // the SDK's default version has no Live endpoint
}

// Gemini errors arrive as raw JSON text; show people the sentence inside.
const clean = e => { try { return new Error(JSON.parse(e.message).error.message); } catch { return e; } };
// Models are sometimes overloaded (429/503), hang (504) or are closed to new projects (404). Try the chosen one,
// then each backup in turn. MODEL_FALLBACK in .env takes a comma-separated list to change the order.
const FALLBACKS = (process.env.MODEL_FALLBACK || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash,gemini-2.5-flash').split(',').map(s => s.trim()).filter(Boolean);
// One pass only: someone is waiting on the other end, and for long waits the person picks models themselves (generateAsking).
async function generate(g, req, timeout = 90000) {
  const seen = new Set();
  for (const model of new Set([req.model, ...FALLBACKS])) {
    try { return await g.models.generateContent({ ...req, model, config: { ...req.config, httpOptions: { timeout, apiVersion: 'v1beta' } } }); }
    catch (e) {
      if (![404, 429, 503, 504].includes(e.status)) throw clean(e);
      seen.add(e.status);
      console.warn(`${model} unavailable (${e.status})`);
    }
  }
  throw Object.assign(new Error(seen.size === 1 && seen.has(429) // quotas are per model, so this means every one ran out
    ? 'Every Gemini model has used up its quota for this API key. Wait a minute and try again; daily limits reset at midnight Pacific time.'
    : 'Gemini is busy right now: every model was overloaded or too slow. Wait a few minutes and try again.'), { busy: true });
}

// The person picked the models, best first. Try them in that order, and when one fails ask them before moving on.
// ask(question, {choice: label}) resolves to the chosen key.
async function generateAsking(g, req, models, ask, onStage) {
  for (let i = 0; ;) {
    const model = models[i];
    onStage(`Writing the procedure with ${model}`);
    try {
      const res = await g.models.generateContent({ ...req, model, config: { ...req.config, httpOptions: { timeout: 90000, apiVersion: 'v1beta' } } });
      return { res, model };
    } catch (e) {
      if (![404, 429, 503, 504].includes(e.status)) throw clean(e);
      console.warn(`${model} unavailable (${e.status}); asking which model to use next`);
      const why = e.status === 404 ? 'is not available to your project' : e.status === 504 ? 'took too long to answer'
        : e.status === 429 ? 'has used up its quota for this API key' : 'is busy right now';
      const next = models[i + 1];
      const choice = await ask(next ? `${model} ${why}. Switch to ${next}?` : `${model} ${why}, and it was the last model you picked.`, {
        ...(next ? { next: `Switch to ${next}` } : models.length > 1 ? { restart: `Start again from ${models[0]}` } : {}),
        retry: `Try ${model} again`, stop: 'Stop',
      });
      if (choice === 'stop') throw new Error('Stopped before a procedure was written. Nothing was saved.');
      i = choice === 'next' ? i + 1 : choice === 'restart' ? 0 : i;
    }
  }
}

// Orders procedure-writing models best first: newest version, then Pro > Flash > Flash-Lite. Other models are left out.
const TIERS = { pro: 3, flash: 2, 'flash-lite': 1 };
export function rankModels(names) {
  return names.map(name => {
    const m = /^gemini-(\d+(?:\.\d+)?)-(pro|flash-lite|flash)(?:-latest|-preview)?$/.exec(name);
    return m && { name, tier: m[2], v: +m[1], t: TIERS[m[2]] };
  }).filter(Boolean).sort((a, b) => b.v - a.v || b.t - a.t).map(({ name, tier }) => ({ name, tier }));
}

let modelCache;
export async function listModels() {
  if (modelCache) return modelCache;
  const sop = [], live = [];
  for await (const m of await ai().models.list({ config: { pageSize: 200 } })) {
    const name = m.name.replace(/^models\//, ''), acts = m.supportedActions || [];
    if (acts.includes('bidiGenerateContent')) live.push(name);
    else if (acts.includes('generateContent') && /gemini/.test(name) && !/tts|image|embedding/.test(name)) sop.push(name);
  }
  return modelCache = { sop, live };
}

export const sopModel = () => getSetting('modelSop') || process.env.MODEL_SOP || 'gemini-3.8-flash';
export const liveModel = async () => getSetting('modelLive') || process.env.MODEL_LIVE || 'gemini-3.8-live';

const procedureSchema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    spoken_language: { type: Type.STRING, description: 'Language the expert speaks in the video' },
    safety_gear: { type: Type.ARRAY, items: { type: Type.STRING } },
    steps: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: {
      instruction: { type: Type.STRING, description: 'One short imperative sentence' },
      key_frame_seconds: { type: Type.INTEGER, description: 'Second of the video that best shows this step done right' },
      tools: { type: Type.ARRAY, items: { type: Type.STRING } },
      quality_check: { type: Type.STRING },
      safety_warning: { type: Type.STRING, description: 'Empty if none' },
      what_it_looks_like: { type: Type.STRING, description: 'What a camera sees when this step is done right, so a coach can verify it' },
    }, required: ['instruction', 'key_frame_seconds', 'what_it_looks_like'] } },
  },
  required: ['title', 'steps', 'safety_gear'],
};

// Returns the video ID of a youtube.com/watch, youtu.be or youtube.com/shorts link, or '' if it isn't one.
export function youtubeId(link) {
  let u; try { u = new URL(String(link).trim()); } catch { return ''; }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, ''), id = /^[\w-]{11}$/;
  const v = host === 'youtu.be' ? u.pathname.slice(1) : host === 'youtube.com'
    ? (u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1]) : '';
  return id.test(v || '') ? v : '';
}

// source is { path, mimeType } for an uploaded file, or { youtube: videoId } for a public YouTube video,
// which Gemini watches straight from YouTube with no download. With models + ask, the person's chosen models are tried
// in order and they are asked before each switch; without them, the default model and backups are tried automatically.
export async function buildProcedure(source, onStage, { models, ask } = {}) {
  const g = ai();
  let f, video;
  if (source.youtube) video = { fileData: { fileUri: `https://www.youtube.com/watch?v=${source.youtube}` } };
  else {
    onStage('Sending the video to Gemini');
    f = await g.files.upload({ file: source.path, config: { mimeType: source.mimeType } });
    while (f.state === 'PROCESSING') {
      onStage('Gemini is watching the video');
      await new Promise(r => setTimeout(r, 3000));
      f = await g.files.get({ name: f.name });
    }
    if (f.state === 'FAILED') throw new Error('Gemini could not process this video. Try a shorter clip or MP4 format.');
    video = createPartFromUri(f.uri, f.mimeType);
  }
  onStage(source.youtube ? 'Gemini is watching the YouTube video' : 'Writing the procedure');
  try {
    const req = {
      contents: createUserContent([video,
        'You are a manufacturing training engineer. This video shows an experienced worker doing a shop-floor task while explaining it, ' +
        'possibly in Hindi, Tamil, Marathi or another Indian language. Write the standard work procedure in plain English. ' +
        'List every step in order, one physical action per step, in words a first-time factory worker understands. ' +
        'Include tools, the quality check, any safety warning the expert gives or that the task plainly needs, and the safety gear required.']),
      config: { responseMimeType: 'application/json', responseSchema: procedureSchema },
    };
    const { res, model } = models?.length && ask ? await generateAsking(g, req, models, ask, onStage)
      : { res: await generate(g, { ...req, model: sopModel() }), model: '' };
    const p = JSON.parse(res.text);
    if (!p.steps?.length) throw new Error('Gemini found no steps in this video.');
    if (source.youtube) p.source = `https://www.youtube.com/watch?v=${source.youtube}`;
    if (model) p.model = model;
    return p;
  } catch (e) {
    // A private, age-restricted or removed video fails inside Gemini with a vague message, so add the likely cause.
    if (source.youtube && !e.busy && !/no steps|^Stopped/.test(e.message)) e.message += ' (The YouTube video must be public, not unlisted, private or age-restricted. For an unlisted video, download it and upload the file instead.)';
    throw e;
  } finally {
    if (f) g.files.delete({ name: f.name }).catch(() => {});
  }
}

// A second, independent look before a step counts. The live coach can talk itself into "done"; this asks a fast model
// one strict question about the newest camera picture. Unrelated, blurry or doubtful pictures are a "no".
// ponytail: judges a single picture; send the last few frames if one picture proves too little for some steps.
const VERIFY_MODELS = (process.env.MODEL_VERIFY || 'gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite').split(',').map(s => s.trim()).filter(Boolean);
export async function verifyStep(step, jpegBase64) {
  const prompt = `You check a factory trainee's work from one camera picture. The step just finished should be: "${step.instruction}". ` +
    `When it is done right it looks like: "${step.what_it_looks_like || step.instruction}". ` +
    'Judge the STATE of the work, not what the hands are doing at this moment: the trainee may already be starting the next step. ' +
    'Answer done=true if the relevant part of the work is visible and is in the state this step produces, or in a later state that ' +
    'could only exist after this step was done. Answer done=false if the work is visibly before this step, if the picture shows ' +
    'something unrelated to this task, if the relevant part is hidden, too dark or blurry, or if you are not sure. ' +
    'Give the reason in one short English sentence: what you see and, if not done, what needs to be visible.';
  const g = ai(), until = Date.now() + 10000; // the live coach is silent until this answers, so 10 s in all, not 12 s a model
  for (const model of VERIFY_MODELS) {
    const left = until - Date.now();
    if (left < 1500) break;
    try {
      const res = await g.models.generateContent({
        model, contents: createUserContent([createPartFromBase64(jpegBase64, 'image/jpeg'), prompt]),
        config: { responseMimeType: 'application/json', httpOptions: { timeout: left, apiVersion: 'v1beta' },
          responseSchema: { type: Type.OBJECT, properties: { done: { type: Type.BOOLEAN }, reason: { type: Type.STRING } }, required: ['done', 'reason'] } },
      });
      const v = JSON.parse(res.text);
      return { done: v.done === true, reason: String(v.reason || '').slice(0, 240), model };
    } catch (e) { console.warn(`step check with ${model} failed (${e.status || e.message})`); }
  }
  return { done: false, busy: true, reason: 'the picture could not be checked right now' };
}

// Suggests clearer wording for a step that keeps causing mistakes, from the mistakes the coach logged on it.
// A supervisor reads, edits and approves it; nothing changes on its own.
export async function suggestRewording(p, n, mistakes) {
  const s = p.steps[n - 1], details = [...new Set(mistakes.filter(d => d && !/marked by the trainee/.test(d)))].slice(0, 20);
  const res = await generate(ai(), {
    model: process.env.MODEL_TRANSLATE || FALLBACKS[0],
    contents: `You improve factory work instructions for first-time workers. Trainees keep making mistakes on one step of "${p.title}".\n` +
      `Step ${n}: "${s.instruction}"\n` +
      (n > 1 ? `The step before it: "${p.steps[n - 2].instruction}"\n` : '') + (p.steps[n] ? `The step after it: "${p.steps[n].instruction}"\n` : '') +
      (s.what_it_looks_like ? `Done right, it looks like: "${s.what_it_looks_like}"\n` : '') + (s.quality_check ? `Quality check: "${s.quality_check}"\n` : '') +
      (details.length ? `Mistakes the coach logged on this step:\n- ${details.join('\n- ')}\n` : 'Trainees often get this step wrong, but no details were logged.\n') +
      'Rewrite only this step\'s instruction so these mistakes stop happening: one or two short, plain English sentences in the imperative, ' +
      'the same physical action, no new steps. Keep tool names and exact numbers (sizes, counts, torque). Saying what "right" looks like is fine. ' +
      'Then give the reason in one short sentence.',
    config: { responseMimeType: 'application/json', responseSchema: { type: Type.OBJECT,
      properties: { instruction: { type: Type.STRING }, why: { type: Type.STRING } }, required: ['instruction', 'why'] } },
  }, 30000);
  const out = JSON.parse(res.text);
  return { instruction: String(out.instruction || '').trim().slice(0, 300), why: String(out.why || '').trim().slice(0, 300), mistakes: details.length };
}

// Returns the worker-facing text of a procedure in another language, in the same shape and order.
export async function translateProcedure(p, lang) {
  const src = { title: p.title, safety_gear: p.safety_gear, steps: p.steps.map(s => ({ instruction: s.instruction, quality_check: s.quality_check || '', safety_warning: s.safety_warning || '' })) };
  const str = { type: Type.STRING };
  const ask = () => generate(ai(), {
    model: process.env.MODEL_TRANSLATE || FALLBACKS[0], // a fast model: translating text is easy, and a trainee is waiting
    contents: `Translate every string value in this factory work procedure into ${LANGS[lang]}, as spoken on an Indian shop floor: simple everyday words. ` +
      `Tool and part names that workers say in English stay English words, but spelled in the ${LANGS[lang]} script as they sound. ` +
      `Write everything in the ${LANGS[lang]} script only: never Latin letters (no romanised text) and never letters of any other script. Units like mm and acronyms like ESD may stay as they are. ` +
      `The text is read aloud by a voice, so use normal sentence punctuation only, no symbols. ` +
      `Keep the structure, the order and the number of steps exactly the same. Keep empty strings empty.\n${JSON.stringify(src)}`,
    config: { responseMimeType: 'application/json', responseSchema: { type: Type.OBJECT, properties: {
      title: str, safety_gear: { type: Type.ARRAY, items: str },
      steps: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { instruction: str, quality_check: str, safety_warning: str }, required: ['instruction'] } },
    }, required: ['title', 'steps'] } },
  }, 30000); // short text, and a trainee is waiting: if this fails, the cards stay in English
  for (let attempt = 1; ; attempt++) {
    const t = JSON.parse((await ask()).text);
    if (t.steps?.length !== p.steps.length) throw new Error('Translation came back with a different number of steps.');
    if (ownScriptShare(t, lang) >= 0.9) return t;
    if (attempt === 3) throw new Error(`Translation into ${LANGS[lang]} came back in the wrong script.`);
  }
}

// Share of a translation's letters written in its language's own script. Romanised "Hinglish", or words in another
// script, push it down; acronyms (ESD) and units (mm) don't count.
const SCRIPT = { en: 'Latin', hi: 'Devanagari', mr: 'Devanagari', ta: 'Tamil', te: 'Telugu', bn: 'Bengali' };
export function ownScriptShare(t, lang) {
  const text = JSON.stringify(t).replace(/"(title|steps|instruction|quality_check|safety_warning|safety_gear)"/g, '')
    .replace(/\b([A-Z]{2,}|mm|cm|kg|Nm|V|A)\b/g, ''); // acronyms and units may stay in Latin letters
  const letters = text.match(/[\p{L}\p{M}]/gu) || [], mine = new RegExp(`\\p{Script=${SCRIPT[lang] || 'Latin'}}`, 'u'); // marks = vowel signs
  return letters.length ? letters.filter(c => mine.test(c)).length / letters.length : 1;
}
