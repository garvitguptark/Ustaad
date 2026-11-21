// Records the home page demo's Hindi and Tamil step cards with Gemini's voice, so the demo speaks on devices that have
// no Hindi/Tamil voice of their own. Run again after changing HERO_DEMO in site/assets/site.js: node scripts/demo-voice.mjs
// -> site/assets/voice/<lang>-<n>.wav (n = step 0-4, 5 = the "well done" line), 24 kHz mono
import '../env.js';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.join(import.meta.dirname, '..'), OUT = path.join(ROOT, 'site/assets/voice');
const src = fs.readFileSync(path.join(ROOT, 'site/assets/site.js'), 'utf8');
const HERO_DEMO = Function(`return ${src.match(/const HERO_DEMO = (\[[\s\S]*?\n\]);/)[1]}`)();
const NAME = { hi: 'Hindi', ta: 'Tamil' }, MODELS = ['gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];
// ponytail: gemini-3.8-flash-tts read the style note aloud too (clips 3-4x too long), so it's left out
// same words the page shows on the card (cardWords in site.js), units spoken out
const MM = { hi: 'मिलीमीटर', ta: 'மில்லிமீட்டர்' };
const lines = L => [...L.steps.map(s => s.filter(Boolean).join(L.lang === 'hi' ? '। ' : '. ')), `${L.done} ${L.doneMsg}`]
  .map(t => t.replace(/(\d)\s*mm\b/g, `$1 ${MM[L.lang]}`));

async function say(text, lang) {
  for (const model of MODELS) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: `Read this aloud in ${NAME[lang]}, like a calm, friendly senior worker on a factory floor: ${text}` }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } } } } }),
    });
    if (!r.ok) { console.log(`  ${model}: ${r.status}`); await new Promise(r => setTimeout(r, 5000)); continue; }
    const part = (await r.json()).candidates?.[0]?.content?.parts?.find(p => p.inlineData);
    const pcm = part && Buffer.from(part.inlineData.data, 'base64'); // 16-bit PCM, 24 kHz mono
    // a clip far longer than its words means the model said more than the line: try again
    if (pcm && pcm.length / 48000 <= text.length * 0.12 + 2) return pcm;
    console.log(`  ${model}: ${pcm ? `${(pcm.length / 48000).toFixed(1)}s is too long, retrying` : 'no audio'}`); await new Promise(r => setTimeout(r, 3000));
  }
  throw new Error(`no voice model answered for: ${text}`);
}
const wav = pcm => { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40); return Buffer.concat([h, pcm]); };

fs.mkdirSync(OUT, { recursive: true });
for (const L of HERO_DEMO.filter(L => NAME[L.lang])) {
  for (const [n, text] of lines(L).entries()) {
    const pcm = await say(text, L.lang);
    fs.writeFileSync(path.join(OUT, `${L.lang}-${n}.wav`), wav(pcm));
    console.log(`${L.lang}-${n}.wav ${(pcm.length / 48000).toFixed(1)}s  ${text}`);
  }
}
