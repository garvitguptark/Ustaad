// Everything that talks to Gemini over plain request/response: procedure writing, translation, model listing.
import { GoogleGenAI, Type, createUserContent, createPartFromUri } from '@google/genai';
import { getSetting } from './db.js';

export const LANGS = { en: 'English', hi: 'Hindi', ta: 'Tamil', mr: 'Marathi', te: 'Telugu', bn: 'Bengali' };

export const hasKey = () => !!process.env.GEMINI_API_KEY;
export function ai() {
  if (!hasKey()) throw new Error('No Gemini API key. Add GEMINI_API_KEY to the .env file and restart the server.');
  return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1beta' } }); // the SDK's default version has no Live endpoint
}

// Gemini errors arrive as raw JSON text; show people the sentence inside.
const clean = e => { try { return new Error(JSON.parse(e.message).error.message); } catch { return e; } };
// The newest models are sometimes overloaded (429/503) or hang (504). Give the main one 90 s, then fall back (with 5 minutes) to an older, steadier one.
// ponytail: fixed fallback name; make it a setting if it ever needs to differ per plant.
const FALLBACK = process.env.MODEL_FALLBACK || 'gemini-2.5-flash';
async function generate(g, req) {
  const models = [...new Set([req.model, FALLBACK])];
  for (const [i, model] of models.entries()) {
    try { return await g.models.generateContent({ ...req, model, config: { ...req.config, httpOptions: { timeout: i ? 300000 : 90000, apiVersion: 'v1beta' } } }); }
    catch (e) {
      if (i === models.length - 1 || ![429, 503, 504].includes(e.status)) throw clean(e);
      console.warn(`${model} unavailable (${e.status}); falling back to ${models[i + 1]}`);
    }
  }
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

export async function buildProcedure(videoPath, mimeType, onStage) {
  const g = ai();
  onStage('Sending the video to Gemini');
  let f = await g.files.upload({ file: videoPath, config: { mimeType } });
  while (f.state === 'PROCESSING') {
    onStage('Gemini is watching the video');
    await new Promise(r => setTimeout(r, 3000));
    f = await g.files.get({ name: f.name });
  }
  if (f.state === 'FAILED') throw new Error('Gemini could not process this video. Try a shorter clip or MP4 format.');
  onStage('Writing the procedure');
  try {
    const res = await generate(g, {
      model: sopModel(),
      contents: createUserContent([createPartFromUri(f.uri, f.mimeType),
        'You are a manufacturing training engineer. This video shows an experienced worker doing a shop-floor task while explaining it, ' +
        'possibly in Hindi, Tamil, Marathi or another Indian language. Write the standard work procedure in plain English. ' +
        'List every step in order, one physical action per step, in words a first-time factory worker understands. ' +
        'Include tools, the quality check, any safety warning the expert gives or that the task plainly needs, and the safety gear required.']),
      config: { responseMimeType: 'application/json', responseSchema: procedureSchema },
    });
    const p = JSON.parse(res.text);
    if (!p.steps?.length) throw new Error('Gemini found no steps in this video.');
    return p;
  } finally {
    g.files.delete({ name: f.name }).catch(() => {});
  }
}

// Returns the worker-facing text of a procedure in another language, in the same shape and order.
export async function translateProcedure(p, lang) {
  const src = { title: p.title, safety_gear: p.safety_gear, steps: p.steps.map(s => ({ instruction: s.instruction, quality_check: s.quality_check || '', safety_warning: s.safety_warning || '' })) };
  const str = { type: Type.STRING };
  const res = await generate(ai(), {
    model: sopModel(),
    contents: `Translate every string value in this factory work procedure into ${LANGS[lang]}, as spoken on an Indian shop floor: simple everyday words, ` +
      `and keep tool names that workers say in English. Keep the structure, the order and the number of steps exactly the same. Keep empty strings empty.\n${JSON.stringify(src)}`,
    config: { responseMimeType: 'application/json', responseSchema: { type: Type.OBJECT, properties: {
      title: str, safety_gear: { type: Type.ARRAY, items: str },
      steps: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { instruction: str, quality_check: str, safety_warning: str }, required: ['instruction'] } },
    }, required: ['title', 'steps'] } },
  });
  const t = JSON.parse(res.text);
  if (t.steps?.length !== p.steps.length) throw new Error('Translation came back with a different number of steps.');
  return t;
}
