// Ustaad marketing site. Plain JS, no dependencies.
// Loaded as a blocking script in <head> so html.js is set before first paint (fail-open).
document.documentElement.classList.add('js');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.addEventListener('DOMContentLoaded', () => {
  for (const f of [stickyHead, menu, reveals, pauses, offscreenPause, heroCoachCard, interactiveFlow, archTracer, stationExplorer, pricingCalc, pilotForm]) {
    try { f(); } catch (e) { console.error(e); }
  }
});

// ---------- subtle header elevation on scroll ----------
function stickyHead() {
  const head = document.querySelector('.site-head');
  if (!head) return;
  const sync = () => head.classList.toggle('scrolled', scrollY > 18);
  addEventListener('scroll', sync, { passive: true });
  sync();
}

// ---------- mobile menu: disclosure button, Esc closes, focus moves in and back ----------
function menu() {
  const btn = document.querySelector('.menu-btn'), nav = document.getElementById('site-nav');
  if (!btn || !nav) return;
  const isOpen = () => btn.getAttribute('aria-expanded') === 'true';
  const set = open => { btn.setAttribute('aria-expanded', String(open)); nav.classList.toggle('open', open); };
  btn.addEventListener('click', () => { set(!isOpen()); if (isOpen()) nav.querySelector('a')?.focus(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) { set(false); btn.focus(); } });
  document.addEventListener('click', e => { if (isOpen() && !nav.contains(e.target) && !btn.contains(e.target)) set(false); });
  nav.addEventListener('focusout', e => { if (isOpen() && e.relatedTarget && !nav.contains(e.relatedTarget) && e.relatedTarget !== btn) set(false); });
  nav.addEventListener('click', e => { if (e.target.closest('a')) set(false); });
}

// ---------- scroll entrances + count-up ----------
function reveals() {
  if (reduce || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      e.target.classList.remove('pre');
      e.target.querySelectorAll('[data-count]').forEach(countUp);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  for (const el of document.querySelectorAll('.reveal')) {
    if (el.getBoundingClientRect().top < innerHeight) continue;
    el.classList.add('pre');
    el.querySelectorAll('[data-count]').forEach(n => { n.textContent = '0'; });
    io.observe(el);
  }
}
function countUp(n) {
  const to = Number(n.dataset.count), t0 = performance.now(), dur = 1200;
  const dp = (n.dataset.count.split('.')[1] || '').length;
  const fmt = { minimumFractionDigits: dp, maximumFractionDigits: dp };
  const tick = t => {
    const p = Math.min(1, (t - t0) / dur);
    n.textContent = (to * (1 - (1 - p) ** 3)).toLocaleString('en-IN', fmt);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- pause buttons (WCAG 2.2.2) ----------
function pauses() {
  for (const b of document.querySelectorAll('[data-pause]')) {
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      document.querySelector(b.dataset.pause)?.classList.toggle('user-paused', on);
    });
  }
}

// ---------- stop looping animations in sections nobody can see (the hero handles its own) ----------
function offscreenPause() {
  if (!('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver(entries => {
    for (const e of entries) e.target.classList.toggle('off', !e.isIntersecting);
  });
  document.querySelectorAll('main section:not(.hero-stage)').forEach(s => io.observe(s));
}

// ---------- optional Web Audio earcons & speech ----------
let audioCtx = null;
function playDemoChime(kind) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    if (kind === 'ok') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880, now + 0.09);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 0.28);
    } else if (kind === 'bad') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.setValueAtTime(175, now + 0.11);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 0.32);
    }
  } catch {}
}

// A voice that really speaks this language. Without one the browser falls back to an English voice,
// which reads Hindi/Tamil script as noise and punctuation, so we stay silent instead.
let voices = [];
const loadVoices = () => { voices = window.speechSynthesis?.getVoices() || []; };
loadVoices(); window.speechSynthesis?.addEventListener?.('voiceschanged', loadVoices);
function voiceFor(langCode) {
  const own = voices.filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(langCode));
  return own.find(v => /google/i.test(v.name)) || own.find(v => /in$/i.test(v.lang)) || own[0] || null;
}
const SPOKEN_MM = { hi: 'मिलीमीटर', ta: 'மில்லிமீட்டர்', en: 'millimetres' };
// Hindi and Tamil cards are pre-recorded (scripts/demo-voice.mjs): most devices have no voice for them.
// clip = step 0-4, 5 = the "well done" line.
const RECORDED = new Set(['hi', 'ta']), demoAudio = new Audio();
function stopDemoVoice() { demoAudio.pause(); window.speechSynthesis?.cancel(); }
function speakDemoVoice(text, langCode, clip) {
  try {
    stopDemoVoice();
    if (RECORDED.has(langCode) && clip != null) {
      demoAudio.src = `/assets/voice/${langCode}-${clip}.wav`;
      demoAudio.play().catch(() => {});
      return true;
    }
    if (!window.speechSynthesis) return false;
    const voice = voiceFor(langCode);
    if (!voice) return false;
    const said = text.replace(/\s*[—–]\s*/g, ', ').replace(/⚠/g, '').replace(/(\d)\s*mm\b/g, `$1 ${SPOKEN_MM[langCode] || 'mm'}`);
    const u = new SpeechSynthesisUtterance(said);
    u.voice = voice; u.lang = voice.lang;
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
    return true;
  } catch { return false; }
}

// ---------- hero: full-size interactive live station phone mockup ----------
const HERO_DEMO = [
  {
    lang: 'hi', stepWord: 'चरण', done: 'शाबाश!', doneMsg: 'सभी चरण पूरे हुए। सुपरवाइज़र पुष्टि करेंगे।',
    faultStep: 0, faultReason: 'Safety glasses not on',
    steps: [
      ['ESD पट्टा और सुरक्षा चश्मा पहनिए', 'पट्टे की क्लिप मैट से जोड़िए'],
      ['तार का 5 mm इंसुलेशन छीलिए', 'ब्लेड से उंगलियाँ बचाइए'],
      ['टर्मिनल को क्रिम्पर के जबड़े में रखिए', ''],
      ['हैंडल तब तक दबाइए जब तक क्रिम्पर खुद न खुले', 'उंगलियाँ जबड़े से दूर रखिए'],
      ['तार खींचकर क्रिम्प जाँचिए', ''],
    ],
    beats: [
      ['', 'नमस्ते! पहले अपना ESD पट्टा और चश्मा पहनिए।'],
      ['bad', 'रुकिए — चश्मा अभी नहीं पहना। पहले अपना चश्मा पहनिए।'],
      ['ok', 'अच्छा। अब तार का 5 mm इंसुलेशन छीलिए।'],
      ['ok', 'बहुत बढ़िया। अब टर्मिनल को जबड़े में रखिए।'],
      ['ok', 'अब हैंडल दबाते रहिए, जब तक क्रिम्पर खुद न खुले।'],
      ['ok', 'ठीक है। अब तार को हल्का खींचकर जाँचिए।'],
      ['ok', 'शाबाश! क्रिम्प पक्का है।'],
    ]
  },
  {
    lang: 'ta', stepWord: 'படி', done: 'அருமை!', doneMsg: 'எல்லா படிகளும் முடிந்தன. மேற்பார்வையாளர் உறுதி செய்வார்.',
    faultStep: 0, faultReason: 'Safety glasses not on',
    steps: [
      ['ESD பட்டையும் பாதுகாப்பு கண்ணாடியும் அணியுங்கள்', 'பட்டையை மேட்டுடன் இணையுங்கள்'],
      ['கம்பியில் 5 mm இன்சுலேஷனை உரியுங்கள்', 'பிளேடில் கவனமாக இருங்கள்'],
      ['டெர்மினலை கிரிம்பரில் சரியாக வையுங்கள்', ''],
      ['கிரிம்பர் தானாகத் திறக்கும் வரை அழுத்துங்கள்', 'விரல்களை விலக்கி வையுங்கள்'],
      ['கம்பியை இழுத்து கிரிம்பைச் சோதியுங்கள்', ''],
    ],
    beats: [
      ['', 'வணக்கம்! முதலில் ESD பட்டையும் கண்ணாடியும் அணியுங்கள்.'],
      ['bad', 'ஒரு நிமிடம் — பாதுகாப்பு கண்ணாடி அணியுங்கள்.'],
      ['ok', 'நல்லது. இப்போது கம்பியில் 5 mm உரியுங்கள்.'],
      ['ok', 'சரி. இப்போது டெர்மினலை கிரிம்பரில் வையுங்கள்.'],
      ['ok', 'இப்போது கிரிம்பர் திறக்கும் வரை அழுத்துங்கள்.'],
      ['ok', 'நல்லது. கம்பியை மெதுவாக இழுத்துப் பாருங்கள்.'],
      ['ok', 'அருமை! கிரிம்ப் உறுதியாக இருக்கிறது.'],
    ]
  },
  {
    lang: 'en', stepWord: 'Step', done: 'Well done!', doneMsg: 'All steps complete. Your supervisor will sign off.',
    faultStep: 3, faultReason: 'Crimper released early',
    steps: [
      ['Put on your ESD strap and safety glasses', 'Clip the strap to the mat'],
      ['Strip 5 mm of insulation', 'Keep fingers clear of the blade'],
      ['Seat the terminal in the crimper jaw', ''],
      ['Squeeze until the crimper releases', 'Keep fingers clear of the jaws'],
      ['Pull-test the crimp', ''],
    ],
    beats: [
      ['', 'Hi! First, put on your ESD strap and safety glasses.'],
      ['ok', 'Good. Now strip 5 mm of insulation from the wire.'],
      ['ok', 'Nice and clean. Seat the terminal in the crimper jaw.'],
      ['ok', 'Now squeeze the handles until the crimper releases.'],
      ['bad', 'Stop — you let go early. Squeeze all the way until it releases.'],
      ['ok', 'That’s it. Now give the wire a gentle pull to test it.'],
      ['ok', 'Well done! The crimp is solid.'],
    ]
  }
];

function heroCoachCard() {
  const stage = document.getElementById('hero-stage');
  const fig = document.getElementById('demo');
  if (!stage || !fig) return;
  const scr = fig.querySelector('.screen'), q = s => scr.querySelector(s);
  const segs = scr.querySelectorAll('.segs i'), cap = q('.c-caption'), orb = q('.orb'), card = q('.c-card');
  const over = q('.c-over'), errsEl = q('.c-errs'), countEl = q('.c-count');
  const langBtns = fig.querySelectorAll('[data-demo-lang]');
  const mistakeBtn = document.getElementById('demo-mistake');
  const soundBtn = document.getElementById('demo-sound');
  const hudOrb = document.getElementById('hud-orb'), hudLight = document.getElementById('hud-light'), hudCheck = document.getElementById('hud-check');
  const n = 5;

  let onScreen = true, soundOn = false, activeIdx = 0, token = 0;
  const live = () => onScreen && !document.hidden && !stage.classList.contains('user-paused');
  const sync = () => stage.classList.toggle('off', !live());
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; sync(); }).observe(stage);
  }
  document.addEventListener('visibilitychange', sync);

  const wait = (ms, t) => new Promise(res => {
    const tick = () => {
      if (t !== token) return res(false);
      if (live()) ms -= 50;
      if (ms > 0) setTimeout(tick, 50); else res(true);
    };
    setTimeout(tick, 50);
  });

  const updateHud = (mode, stepNum, detail) => {
    if (!hudOrb || !hudLight || !hudCheck) return;
    if (mode === 'bad') {
      hudOrb.className = 'hud-orb bad';
      hudLight.className = 'hud-val bad';
      hudLight.textContent = `Advisory hold · ${detail}`;
      hudCheck.className = 'hud-val bad';
      hudCheck.textContent = `Step ${stepNum} blocked ✗`;
    } else if (mode === 'ok') {
      hudOrb.className = 'hud-orb good';
      hudLight.className = 'hud-val good';
      hudLight.textContent = `Step ${stepNum} confirmed ✓`;
      hudCheck.className = 'hud-val good';
      hudCheck.textContent = 'Verified ✓';
    } else if (mode === 'done') {
      hudOrb.className = 'hud-orb good';
      hudLight.className = 'hud-val good';
      hudLight.textContent = 'All 5 steps confirmed';
      hudCheck.className = 'hud-val good';
      hudCheck.textContent = '5/5 pictures saved';
    } else {
      hudOrb.className = 'hud-orb';
      hudLight.className = 'hud-val';
      hudLight.textContent = `Step ${stepNum} of ${n} · In progress`;
      hudCheck.className = 'hud-val';
      hudCheck.textContent = 'Watching · 1 frame/s';
    }
  };

  const drawStep = (L, i) => {
    const [text, warn] = L.steps[i];
    card.innerHTML = `<div class="ph">${i + 1}</div><div><span class="lbl">${L.stepWord} ${i + 1}/${n}</span><p class="c-h">${text}</p>${warn ? `<p class="warn">⚠ ${warn}</p>` : ''}</div>`;
    card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap');
  };

  const progress = (cur, errs) => {
    segs.forEach((s, k) => { s.className = k < cur ? 'done' : k === cur ? 'cur' : ''; });
    countEl.textContent = `${Math.min(cur + 1, n)}/${n}`;
    errsEl.hidden = !errs;
    errsEl.textContent = `✗ ${errs}`;
    scr.dataset.step = String(cur);
  };

  const flash = kind => {
    scr.classList.add(`flash-${kind}`);
    setTimeout(() => scr.classList.remove(`flash-${kind}`), 900);
  };

  const LANG_NAME = { hi: 'Hindi', ta: 'Tamil', en: 'English' };
  let lastLine = null;
  const voiceOut = (text, lang, clip) => {
    const ok = speakDemoVoice(text, lang, clip);
    if (soundBtn) soundBtn.textContent = ok ? 'Voice on' : `No ${LANG_NAME[lang] || ''} voice on this device`;
  };
  // The voice reads the step card under the phone (what the trainee is told to do), not the caption on the screen.
  const cardWords = (L, i) => i < n ? L.steps[i].filter(Boolean).join(L.lang === 'hi' ? '। ' : '. ') : `${L.done} ${L.doneMsg}`;
  const speak = async (text, lang, t, voiceText, clip) => {
    orb.className = 'orb speaking';
    if (voiceText) { lastLine = [voiceText, lang, clip]; if (soundOn) voiceOut(...lastLine); }
    if (reduce) cap.textContent = text;
    else {
      const words = text.split(' ');
      for (let i = 1; i <= words.length; i++) {
        if (t !== token) return false;
        cap.textContent = words.slice(0, i).join(' ');
        if (!(await wait(165, t))) return false;
      }
    }
    // with Voice on, the next step waits until the card has been read out (at most 10 s)
    for (let k = 0; soundOn && k < 66 && ((!demoAudio.paused && !demoAudio.ended) || window.speechSynthesis?.speaking); k++)
      if (!(await wait(150, t))) return false;
    orb.className = 'orb listening';
    return true;
  };

  const highlightLang = idx => {
    langBtns.forEach((b, j) => b.setAttribute('aria-pressed', String(j === idx)));
  };

  langBtns.forEach((b, idx) => {
    b.addEventListener('click', () => {
      activeIdx = idx;
      token++;
      run(activeIdx, false);
    });
  });

  if (mistakeBtn) {
    mistakeBtn.addEventListener('click', () => {
      token++;
      run(activeIdx, true);
    });
  }

  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      soundOn = !soundOn;
      soundBtn.setAttribute('aria-pressed', String(soundOn));
      soundBtn.textContent = soundOn ? 'Voice on' : 'Voice';
      if (soundOn) {
        playDemoChime('ok');
        if (lastLine) voiceOut(...lastLine);
      } else {
        stopDemoVoice();
      }
    });
  }

  async function run(startIdx = 0, jumpFault = false) {
    const t = token;
    for (let off = 0; ; off++) {
      const k = (startIdx + off) % HERO_DEMO.length;
      activeIdx = k;
      const L = HERO_DEMO[k];
      scr.lang = L.lang;
      highlightLang(k);

      let cur = jumpFault && off === 0 ? L.faultStep : 0;
      let errs = 0;
      cap.textContent = '';
      drawStep(L, cur);
      progress(cur, 0);
      updateHud('watch', cur + 1);
      over.classList.remove('show');
      if (!jumpFault || off > 0) {
        if (!(await wait(450, t))) return;
      }

      const startBeat = jumpFault && off === 0 ? L.beats.findIndex(b => b[0] === 'bad') : 0;
      for (let b = Math.max(0, startBeat); b < L.beats.length; b++) {
        if (t !== token) return;
        const [ev, say] = L.beats[b];
        if (ev === 'bad') {
          errs++;
          flash('bad');
          if (soundOn) playDemoChime('bad');
          updateHud('bad', cur + 1, L.faultReason);
        } else if (ev === 'ok') {
          flash('good');
          if (soundOn) playDemoChime('ok');
          const confirmed = cur + 1;
          cur++;
          updateHud('ok', confirmed);
          if (cur < n) drawStep(L, cur);
        } else {
          updateHud('watch', cur + 1);
        }
        progress(cur, errs);
        if (!(await speak(say, L.lang, t, cur < n ? cardWords(L, cur) : null, cur))) return;
        if (!(await wait(1450, t))) return;
      }
      if (t !== token) return;
      updateHud('done', n);
      q('.c-over-h').textContent = L.done;
      q('.c-over-p').textContent = L.doneMsg;
      over.classList.add('show');
      lastLine = [cardWords(L, n), L.lang, n]; if (soundOn) voiceOut(...lastLine);
      if (reduce) return;
      if (!(await wait(3400, t))) return;
    }
  }

  if (!reduce) {
    setTimeout(() => { if (token === 0) run(0, false); }, 1100);
  }
}

// ---------- interactive 4-stage product cards (Capture, Coach, Certify, Improve) ----------
const PROC_LANGS = {
  en: {
    title: 'Crimp 6-pin connector',
    explained: 'Explained in हिन्दी · Translated to 6 languages',
    steps: [
      ['1. Wear ESD strap and safety glasses', 'Gear: ESD wrist strap, safety glasses', ''],
      ['2. Strip 5 mm of insulation', 'Tool: wire stripper · Check: no cut strands', '⚠ Keep fingers clear of the blade'],
      ['3. Seat the terminal in the crimper jaw', 'Tool: ratchet crimper · Check: terminal sits flat in the die', ''],
    ]
  },
  hi: {
    title: '6-पिन कनेक्टर क्रिम्प करना',
    explained: 'हिन्दी में समझाया गया · 2–5 सेकंड में अनुवादित',
    steps: [
      ['1. ESD पट्टा और सुरक्षा चश्मा पहनिए', 'उपकरण: ESD कलाई पट्टा, सुरक्षा चश्मा', ''],
      ['2. तार का 5 mm इंसुलेशन छीलिए', 'औज़ार: वायर स्ट्रिपर · जाँच: तांबे के तार न कटें', '⚠ ब्लेड से उंगलियाँ बचाइए'],
      ['3. टर्मिनल को क्रिम्पर के जबड़े में रखिए', 'औज़ार: रैचेट क्रिम्पर · जाँच: टर्मिनल डाई में सीधा बैठे', ''],
    ]
  },
  ta: {
    title: '6-பின் கனெக்டர் கிரிம்பிங்',
    explained: 'தமிழில் மொழிபெயர்க்கப்பட்டது · 2–5 விநாடிகள்',
    steps: [
      ['1. ESD பட்டையும் பாதுகாப்பு கண்ணாடியும் அணியுங்கள்', 'பாதுகாப்பு: ESD பட்டை, பாதுகாப்பு கண்ணாடி', ''],
      ['2. கம்பியில் 5 mm இன்சுலேஷனை உரியுங்கள்', 'கருவி: வயர் ஸ்ட்ரிப்பர் · சரிபார்ப்பு: கம்பி இழைகள் வெட்டப்படக்கூடாது', '⚠ பிளேடில் இருந்து விரல்களை விலக்கி வையுங்கள்'],
      ['3. டெர்மினலை கிரிம்பரில் சரியாக வையுங்கள்', 'கருவி: ராட்செட் கிரிம்பர் · சரிபார்ப்பு: டெர்மினல் நேராக பொருந்த வேண்டும்', ''],
    ]
  },
  mr: {
    title: '6-पिन कनेक्टर क्रिम्पिंग',
    explained: 'मराठीत अनुवादित · 2–5 सेकंद',
    steps: [
      ['1. ESD पट्टा आणि सुरक्षा चष्मा घाला', 'साधने: ESD मनगट पट्टा, सुरक्षा चष्मा', ''],
      ['2. वायरचे 5 mm इन्सुलेशन सोला', 'साधन: वायर स्ट्रिपर · तपासणी: तांब्याचे धागे तुटू नयेत', '⚠ ब्लेडपासून बोटे दूर ठेवा'],
      ['3. टर्मिनल क्रिम्परच्या जबड्यात बसवा', 'साधन: रॅचेट क्रिम्पर · तपासणी: टर्मिनल डाईमध्ये सरळ बसले आहे', ''],
    ]
  },
  te: {
    title: '6-పిన్ కనెక్టర్ క్రింపింగ్',
    explained: 'తెలుగులోకి అనువదించబడింది · 2–5 సెకన్లు',
    steps: [
      ['1. ESD స్ట్రాప్ మరియు సేఫ్టీ గ్లాసెస్ ధరించండి', 'పరికరాలు: ESD రిస్ట్ స్ట్రాప్, సేఫ్టీ గ్లాసెస్', ''],
      ['2. వైర్ పైన 5 mm ఇన్సులేషన్ తొలగించండి', 'పరికరం: వైర్ స్ట్రిప్పర్ · తనిఖీ: రాగి తీగలు తెగకూడదు', '⚠ బ్లేడ్ నుండి వేళ్లను దూరంగా ఉంచండి'],
      ['3. టెర్మినల్‌ను క్రింపర్ దవడలో ఉంచండి', 'పరికరం: రాచెట్ క్రింపర్ · తనిఖీ: టెర్మినల్ డైలో సరిగ్గా కూర్చోవాలి', ''],
    ]
  },
  bn: {
    title: '৬-পিন কানেক্টর ক্রিম্পিং',
    explained: 'বাংলায় অনূদিত · ২–৫ সেকেন্ড',
    steps: [
      ['1. ESD স্ট্র্যাপ এবং সেফটি গ্লাস পরুন', 'সরঞ্জাম: ESD রিস্ট স্ট্র্যাপ, সেফটি গ্লাস', ''],
      ['2. তারের 5 mm ইনসুলেশন ছাড়ান', 'যন্ত্র: ওয়্যার স্ট্রিপার · যাচাই: তামার খেই যেন না কাটে', '⚠ ব্লেড থেকে আঙুল দূরে রাখুন'],
      ['3. টার্মিনালটি ক্রিম্পারের চোয়ালে বসান', 'যন্ত্র: র‍্যাচেট ক্রিম্পার · যাচাই: টার্মিনাল ডাইতে সমানভাবে বসেছে', ''],
    ]
  }
};

const COACH_SCENES = {
  qa: {
    step: '2/5', errs: '',
    segs: ['done', 'cur', '', '', ''],
    qaHtml: `
      <p class="qa-q"><span class="qa-l">Trainee · voice</span><span lang="hi">कितना छीलना है?</span><small>“How much do I strip?”</small></p>
      <p class="qa-a"><span class="qa-l">Ustaad · live answer</span><span lang="hi">5 mm, यानी चावल के एक दाने जितना।</span><small>“5 mm, about one grain of rice.”</small></p>`,
    cardStep: '2', cardLbl: 'चरण 2/5', cardH: 'तार का 5 mm इंसुलेशन छीलिए', cardWarn: '⚠ ब्लेड से उंगलियाँ बचाइए'
  },
  gear: {
    step: '1/5', errs: '✗ 1',
    segs: ['cur', '', '', '', ''],
    qaHtml: `
      <p class="qa-a bad"><span class="qa-l">Ustaad · safety gear check</span><span lang="hi">रुकिए — सुरक्षा चश्मा अभी नहीं पहना है। काम शुरू करने से पहले चश्मा पहनिए।</span><small>“Stop — your safety glasses aren’t on yet. Put them on before starting.”</small></p>`,
    cardStep: '1', cardLbl: 'चरण 1/5', cardH: 'ESD पट्टा और सुरक्षा चश्मा पहनिए', cardWarn: '⚠ पट्टे की क्लिप मैट से जोड़िए'
  },
  camera: {
    step: '3/5', errs: '',
    segs: ['done', 'done', 'cur', '', ''],
    qaHtml: `
      <p class="qa-a"><span class="qa-l">Ustaad · cannot_see guard</span><span lang="hi">टर्मिनल साफ़ नहीं दिख रहा है। कृपया काम को कैमरे के सामने दिखाइए, मैं अंदाज़ा नहीं लगाता।</span><small>“I can’t see the terminal clearly. Please show it to the camera — I never guess.”</small></p>`,
    cardStep: '3', cardLbl: 'चरण 3/5', cardH: 'टर्मिनल को क्रिम्पर के जबड़े में रखिए', cardWarn: ''
  }
};

function interactiveFlow() {
  document.querySelectorAll('[data-capture-card]').forEach(card => {
    const titleEl = card.querySelector('[data-cap-title]');
    const expEl = card.querySelector('[data-cap-exp]');
    const listEl = card.querySelector('.mini-steps');
    const btns = card.querySelectorAll('[data-proc-lang]');
    btns.forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.procLang;
        const data = PROC_LANGS[code];
        if (!data) return;
        btns.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        if (titleEl) { titleEl.textContent = data.title; titleEl.lang = code; }
        if (expEl) { expEl.textContent = data.explained; expEl.lang = code; }
        if (listEl) {
          const items = listEl.querySelectorAll('li');
          data.steps.forEach((st, idx) => {
            if (!items[idx]) return;
            const b = items[idx].querySelector('b'), sm = items[idx].querySelector('small'), em = items[idx].querySelector('em');
            if (b) { b.textContent = st[0]; b.lang = code; }
            if (sm) { sm.textContent = st[1]; sm.lang = code; }
            if (em) {
              em.textContent = st[2];
              em.hidden = !st[2];
              em.lang = code;
            }
          });
        }
      });
    });
  });

  document.querySelectorAll('[data-coach-card]').forEach(card => {
    const btns = card.querySelectorAll('[data-coach-scene]');
    const segs = card.querySelectorAll('.segs i');
    const count = card.querySelector('.c-count');
    const errs = card.querySelector('.c-errs');
    const qa = card.querySelector('.qa');
    const ph = card.querySelector('.c-card .ph');
    const lbl = card.querySelector('.c-card .lbl');
    const ch = card.querySelector('.c-card .c-h');
    const warn = card.querySelector('.c-card .warn');
    btns.forEach(btn => {
      btn.addEventListener('click', () => {
        const sc = COACH_SCENES[btn.dataset.coachScene];
        if (!sc) return;
        btns.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        segs.forEach((s, i) => { s.className = sc.segs[i] || ''; });
        if (count) count.textContent = sc.step;
        if (errs) { errs.textContent = sc.errs; errs.hidden = !sc.errs; }
        if (qa) qa.innerHTML = sc.qaHtml;
        if (ph) ph.textContent = sc.cardStep;
        if (lbl) lbl.textContent = sc.cardLbl;
        if (ch) ch.textContent = sc.cardH;
        if (warn) { warn.textContent = sc.cardWarn; warn.hidden = !sc.cardWarn; }
      });
    });
  });

  document.querySelectorAll('[data-certify-card]').forEach(card => {
    const signBtn = card.querySelector('[data-cert-sign]');
    const arunChip = card.querySelector('[data-arun-chip]');
    const awaitCount = card.querySelector('[data-await-count]');
    if (signBtn) {
      signBtn.addEventListener('click', () => {
        signBtn.textContent = 'Signed off ✓';
        signBtn.classList.add('done');
        if (arunChip) { arunChip.className = 'chip good'; arunChip.textContent = 'Certified ✓'; }
        if (awaitCount) awaitCount.textContent = '1';
      });
    }
  });

  document.querySelectorAll('[data-improve-card]').forEach(card => {
    const approveBtn = card.querySelector('[data-reword-approve]');
    const afterVal = card.querySelector('[data-after-val]');
    const afterBar = card.querySelector('[data-after-bar]');
    const chipEl = card.querySelector('[data-improve-chip]');
    if (approveBtn) {
      approveBtn.addEventListener('click', () => {
        approveBtn.textContent = 'Approved · v3 live in 6 languages ✓';
        approveBtn.classList.add('done');
        if (chipEl) { chipEl.className = 'chip good'; chipEl.textContent = 'v3 active'; }
        if (afterVal) afterVal.textContent = '0.1 (after v3)';
        if (afterBar) afterBar.style.setProperty('--w', '10%');
      });
    }
  });
}

// ---------- interactive system architecture packet tracer ----------
const ARCH_TRACES = {
  all: {
    nodes: ['.n-phone', '.n-server', '.n-models', '.n-db'],
    wires: ['.w-a', '.w-b', '.w-c'],
    title: 'All system flows · End-to-end Google Cloud & Gemini architecture',
    desc: 'Phones talk only to Cloud Run (asia-south1). The server holds the Gemini API key, enforces step order, calls Gemini 3.8 Live / 3.8 Flash / 3.5 Flash-Lite, and stores records in AlloyDB via Auth Proxy.'
  },
  capture: {
    nodes: ['.n-phone', '.n-server', '.n-models', '.n-db'],
    wires: ['.w-a', '.w-b', '.w-c'],
    title: 'Trace 1 · Film once → Gemini 3.8 Flash writes SOP → 3.5 Flash-Lite translates',
    desc: 'Senior operator uploads a video or picks a YouTube tutorial → Cloud Run streams to Gemini 3.8 Flash (steps, tools, checks, warnings, key timestamps) → 3.5 Flash-Lite translates into 6 languages in 2–5 s → saved in AlloyDB.'
  },
  coach: {
    nodes: ['.n-phone', '.n-server', '.n-models', '.n-db'],
    wires: ['.w-a', '.w-b', '.w-c'],
    title: 'Trace 2 · Live coaching & 2-model camera verification gate',
    desc: 'Phone streams 16 kHz PCM audio + 1 fps JPEG over WebSocket → Gemini 3.8 Live calls next_step → Layer 1 code verifies step order → Layer 2 Gemini 3.8 Flash independently verifies the camera picture → confirmed JPEG saved to AlloyDB.'
  },
  hold: {
    nodes: ['.n-phone', '.n-server', '.n-models', '.n-db'],
    wires: ['.w-a', '.w-b', '.w-c'],
    title: 'Trace 3 · Mistake caught → Advisory hold & self-improving step rewording',
    desc: 'Coach calls flag_error → Cloud Run logs the mistake in AlloyDB and streams an SSE advisory hold to the Station Light (/light.html) & PLC webhook → Gemini 3.5 Flash-Lite suggests clearer step wording from the error log in ≈1.3 s.'
  }
};

function archTracer() {
  document.querySelectorAll('#arch').forEach(arch => {
    const btns = arch.querySelectorAll('[data-arch-trace]');
    const readoutTitle = arch.querySelector('[data-arch-title]');
    const readoutDesc = arch.querySelector('[data-arch-desc]');
    if (!btns.length) return;

    const applyTrace = key => {
      const t = ARCH_TRACES[key] || ARCH_TRACES.all;
      arch.dataset.trace = key;
      btns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.archTrace === key)));
      arch.querySelectorAll('.node, .n-models, .wire').forEach(el => el.classList.remove('trace-on'));
      if (key !== 'all') {
        [...t.nodes, ...t.wires].forEach(sel => arch.querySelectorAll(sel).forEach(el => el.classList.add('trace-on')));
      }
      if (readoutTitle) readoutTitle.textContent = t.title;
      if (readoutDesc) readoutDesc.textContent = t.desc;
    };

    btns.forEach(btn => btn.addEventListener('click', () => applyTrace(btn.dataset.archTrace)));
  });
}

// ---------- interactive station workbench pins (1-6 directly on the photo) ----------
const STATION_PARTS = {
  '1': ['An ordinary Android phone with Chrome', 'Ustaad runs in the browser. Add it to the home screen and it opens like an app—no special hardware.'],
  '2': ['A stand that points the camera at the work', 'Any bench stand or clamp that keeps the trainee’s hands and the part cleanly in view.'],
  '3': ['No headset, no fixed camera', 'The coach watches through the phone camera, speaks through its speaker, and listens through its mic.'],
  '4': ['A connection to your Ustaad server', 'The phone talks to your server, and your server talks to Gemini. The API key never touches the phone.'],
  '5': ['A QR card on the workstation', 'Print it from the procedure page. Scanning opens that task ready to coach—no typing on a greasy screen.'],
  '6': ['Optional: a station light', 'Open /light.html on a tablet or TV: amber in progress, green when confirmed, red on a mistake. Advice only—not a certified ISO 13849 safety device.']
};

function stationExplorer() {
  document.querySelectorAll('[data-station-explorer]').forEach(root => {
    const nodes = root.querySelectorAll('[data-station-node]');
    const items = root.querySelectorAll('[data-station-item]');
    const overlay = root.querySelector('.station-overlay');
    const srNum = root.querySelector('[data-sr-num]');
    const srTitle = root.querySelector('[data-sr-title]');
    const srDesc = root.querySelector('[data-sr-desc]');
    if (!nodes.length) return;

    const activate = num => {
      nodes.forEach(n => {
        const on = n.dataset.stationNode === num;
        n.classList.toggle('active', on);
        n.setAttribute('aria-pressed', String(on));
      });
      items.forEach(it => it.classList.toggle('active', it.dataset.stationItem === num));
      if (overlay) overlay.dataset.active = num;
      const part = STATION_PARTS[num];
      if (part) {
        if (srNum) srNum.textContent = num;
        if (srTitle) srTitle.textContent = part[0];
        if (srDesc) srDesc.textContent = part[1];
      }
    };

    nodes.forEach(n => {
      n.addEventListener('click', () => activate(n.dataset.stationNode));
      n.addEventListener('mouseenter', () => activate(n.dataset.stationNode));
      n.addEventListener('focus', () => activate(n.dataset.stationNode));
    });
    items.forEach(it => {
      it.addEventListener('click', () => activate(it.dataset.stationItem));
      it.addEventListener('mouseenter', () => activate(it.dataset.stationItem));
      it.addEventListener('focus', () => activate(it.dataset.stationItem));
    });
  });
}

// ---------- interactive plant pricing estimator ----------
function pricingCalc() {
  const slider = document.getElementById('calc-workers');
  if (!slider) return;
  const countEl = document.getElementById('calc-count');
  const totalEl = document.getElementById('calc-total');
  const update = () => {
    const w = Number(slider.value) || 40;
    const cost = w * 249;
    if (countEl) countEl.textContent = `${w} active workers`;
    if (totalEl) totalEl.innerHTML = `₹${cost.toLocaleString('en-IN')}<span>/ month</span>`;
  };
  slider.addEventListener('input', update);
  update();
}

// ---------- request a pilot ----------
function pilotForm() {
  const form = document.getElementById('pilot-form');
  if (!form) return;
  const msg = document.getElementById('form-msg'), btn = form.querySelector('button[type=submit]'), label = btn.textContent;
  form.addEventListener('invalid', () => { msg.textContent = 'Please fill in the highlighted fields.'; }, true);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const fields = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v).trim()]));
    msg.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const res = await fetch('/api/pilot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      const done = document.getElementById('form-done');
      form.hidden = true;
      done.hidden = false;
      done.querySelector('h2').focus();
      dispatchEvent(new Event('pilot-sent')); // counted by the A/B test (experiment.js)
    } catch (err) {
      msg.textContent = err instanceof TypeError ? 'We couldn’t reach the server. Check your connection and try again.' : err.message;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}
