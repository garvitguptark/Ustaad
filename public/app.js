const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = app) => root.querySelector(sel);
const store = { get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let S = { level: 0, hasKey: false, langs: {}, procedures: [], workers: [] };
let cleanup = null; // set by a view that holds a camera, socket or timer

async function api(path, opts = {}) {
  if (opts.json) { opts = { method: 'POST', ...opts, body: JSON.stringify(opts.json), headers: { 'content-type': 'application/json' } }; }
  const r = await fetch('/api/' + path, opts), b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(b.error || `Request failed (${r.status})`), { status: r.status });
  return b;
}

// Words the trainee sees. The coach itself speaks through Gemini; these are only the few on-screen labels.
const NATIVE = { hi: 'हिन्दी', ta: 'தமிழ்', mr: 'मराठी', te: 'తెలుగు', bn: 'বাংলা', en: 'English' };
const T = {
  en: { lang: 'Language', task: 'Task', name: 'Your name', start: 'Start training', step: 'Step', gear: 'Safety gear', preparing: 'Getting ready…', connecting: 'Connecting…', listening: 'Listening', done: 'Well done!', doneMsg: 'All steps complete. Your supervisor will sign off.', finish: 'Finish', stopped: 'Training stopped' },
  hi: { lang: 'भाषा', task: 'काम', name: 'आपका नाम', start: 'ट्रेनिंग शुरू करें', step: 'चरण', gear: 'सुरक्षा उपकरण', preparing: 'तैयारी हो रही है…', connecting: 'जुड़ रहा है…', listening: 'सुन रहा हूँ', done: 'शाबाश!', doneMsg: 'सभी चरण पूरे हुए। सुपरवाइज़र पुष्टि करेंगे।', finish: 'समाप्त', stopped: 'ट्रेनिंग रुक गई' },
  ta: { lang: 'மொழி', task: 'வேலை', name: 'உங்கள் பெயர்', start: 'பயிற்சியைத் தொடங்கு', step: 'படி', gear: 'பாதுகாப்பு உபகரணங்கள்', preparing: 'தயாராகிறது…', connecting: 'இணைக்கிறது…', listening: 'கேட்கிறேன்', done: 'அருமை!', doneMsg: 'எல்லா படிகளும் முடிந்தன. மேற்பார்வையாளர் உறுதி செய்வார்.', finish: 'முடி', stopped: 'பயிற்சி நின்றது' },
  mr: { lang: 'भाषा', task: 'काम', name: 'तुमचे नाव', start: 'प्रशिक्षण सुरू करा', step: 'पायरी', gear: 'सुरक्षा साधने', preparing: 'तयारी होत आहे…', connecting: 'जोडत आहे…', listening: 'ऐकत आहे', done: 'शाब्बास!', doneMsg: 'सर्व पायऱ्या पूर्ण झाल्या. सुपरवायझर मंजुरी देतील.', finish: 'समाप्त', stopped: 'प्रशिक्षण थांबले' },
  te: { lang: 'భాష', task: 'పని', name: 'మీ పేరు', start: 'శిక్షణ ప్రారంభించండి', step: 'దశ', gear: 'భద్రతా పరికరాలు', preparing: 'సిద్ధమవుతోంది…', connecting: 'కనెక్ట్ అవుతోంది…', listening: 'వింటున్నాను', done: 'శభాష్!', doneMsg: 'అన్ని దశలు పూర్తయ్యాయి. సూపర్‌వైజర్ ధృవీకరిస్తారు.', finish: 'ముగించు', stopped: 'శిక్షణ ఆగింది' },
  bn: { lang: 'ভাষা', task: 'কাজ', name: 'আপনার নাম', start: 'প্রশিক্ষণ শুরু করুন', step: 'ধাপ', gear: 'সুরক্ষা সরঞ্জাম', preparing: 'প্রস্তুত হচ্ছে…', connecting: 'সংযোগ হচ্ছে…', listening: 'শুনছি', done: 'সাবাশ!', doneMsg: 'সব ধাপ শেষ। সুপারভাইজার অনুমোদন করবেন।', finish: 'শেষ', stopped: 'প্রশিক্ষণ থেমেছে' },
};

// Search box words, per language: [placeholder, nothing found]
const TS = {
  en: ['Search tasks by name, tool or step', 'No task matches that search.'],
  hi: ['काम, औज़ार या चरण से खोजें', 'इस खोज से कोई काम नहीं मिला।'],
  ta: ['வேலை, கருவி அல்லது படியால் தேடுங்கள்', 'இந்தத் தேடலுக்கு வேலை எதுவும் இல்லை.'],
  mr: ['काम, साधन किंवा पायरीने शोधा', 'या शोधाशी जुळणारे काम नाही.'],
  te: ['పని, పరికరం లేదా దశతో వెతకండి', 'ఈ శోధనకు సరిపోయే పని లేదు.'],
  bn: ['কাজ, যন্ত্র বা ধাপ দিয়ে খুঁজুন', 'এই খোঁজে কোনো কাজ মেলেনি।'],
};
for (const [l, [search, none]] of Object.entries(TS)) Object.assign(T[l], { search, none });
// Guided mode buttons, per language: [step done, mistake]. The phone's own voice reads steps in VOICE's language.
const TG = { en: ['Step done', 'Mistake'], hi: ['चरण पूरा', 'गलती'], ta: ['படி முடிந்தது', 'தவறு'], mr: ['पायरी पूर्ण', 'चूक'], te: ['దశ పూర్తయింది', 'తప్పు'], bn: ['ধাপ শেষ', 'ভুল'] };
for (const [l, [ok, bad]] of Object.entries(TG)) Object.assign(T[l], { ok, bad });
// Everything else on the trainee screens, per language, so a trainee who picks a language sees only that language.
const TX = {
  en: { scan: 'Scan QR', scanTitle: 'Scan station QR', scanHint: 'Point the camera at the station code', cancel: 'Cancel', noScan: "This browser can't scan codes. Scan the station QR with the phone's camera app instead, or paste its link here:", noMatch: 'This code does not match any task here.', camFail: 'Camera not available.', camera: 'Camera', front: 'Front', back: 'Back', needCam: 'Ustaad needs the camera and microphone. Allow them in the browser and try again.', noCam: 'No camera or microphone found. On a phone, open the app over https.', noTasks: 'No task has been filmed yet.', film: 'Film a task', spkOn: 'Sound on speaker. Tap for earphones', spkOff: 'Sound for earphones. Tap for speaker', stopRun: 'Stop training' },
  hi: { scan: 'QR स्कैन करें', scanTitle: 'स्टेशन का QR स्कैन करें', scanHint: 'कैमरा स्टेशन के कोड की ओर करें', cancel: 'रद्द करें', noScan: 'यह ब्राउज़र कोड स्कैन नहीं कर सकता। फ़ोन के कैमरा ऐप से स्टेशन का QR स्कैन करें, या उसका लिंक यहाँ डालें:', noMatch: 'यह कोड यहाँ किसी काम से मेल नहीं खाता।', camFail: 'कैमरा उपलब्ध नहीं है।', camera: 'कैमरा', front: 'सामने', back: 'पीछे', needCam: 'उस्ताद को कैमरा और माइक्रोफ़ोन चाहिए। ब्राउज़र में अनुमति दें और फिर कोशिश करें।', noCam: 'कैमरा या माइक्रोफ़ोन नहीं मिला। फ़ोन पर ऐप https से खोलें।', noTasks: 'अभी तक किसी काम का वीडियो नहीं बना है।', film: 'काम का वीडियो बनाएँ', spkOn: 'आवाज़ स्पीकर पर। ईयरफ़ोन के लिए दबाएँ', spkOff: 'आवाज़ ईयरफ़ोन पर। स्पीकर के लिए दबाएँ', stopRun: 'ट्रेनिंग रोकें' },
  ta: { scan: 'QR ஸ்கேன் செய்', scanTitle: 'நிலைய QR ஐ ஸ்கேன் செய்யவும்', scanHint: 'கேமராவை நிலையக் குறியீட்டை நோக்கிக் காட்டவும்', cancel: 'ரத்துசெய்', noScan: 'இந்த உலாவியால் குறியீடுகளை ஸ்கேன் செய்ய முடியாது. தொலைபேசியின் கேமரா செயலியில் நிலைய QR ஐ ஸ்கேன் செய்யவும், அல்லது அதன் இணைப்பை இங்கே ஒட்டவும்:', noMatch: 'இந்தக் குறியீடு இங்குள்ள எந்த வேலையுடனும் பொருந்தவில்லை.', camFail: 'கேமரா கிடைக்கவில்லை.', camera: 'கேமரா', front: 'முன்', back: 'பின்', needCam: 'உஸ்தாதுக்கு கேமராவும் மைக்ரோஃபோனும் தேவை. உலாவியில் அனுமதித்து மீண்டும் முயற்சிக்கவும்.', noCam: 'கேமரா அல்லது மைக்ரோஃபோன் கிடைக்கவில்லை. தொலைபேசியில் செயலியை https வழியாகத் திறக்கவும்.', noTasks: 'இதுவரை எந்த வேலையும் படமாக்கப்படவில்லை.', film: 'ஒரு வேலையைப் படமாக்கு', spkOn: 'ஒலி ஸ்பீக்கரில். இயர்ஃபோனுக்குத் தட்டவும்', spkOff: 'ஒலி இயர்ஃபோனில். ஸ்பீக்கருக்குத் தட்டவும்', stopRun: 'பயிற்சியை நிறுத்து' },
  mr: { scan: 'QR स्कॅन करा', scanTitle: 'स्टेशनचा QR स्कॅन करा', scanHint: 'कॅमेरा स्टेशनच्या कोडकडे धरा', cancel: 'रद्द करा', noScan: 'हा ब्राउझर कोड स्कॅन करू शकत नाही. फोनच्या कॅमेरा ॲपने स्टेशनचा QR स्कॅन करा, किंवा त्याची लिंक इथे टाका:', noMatch: 'हा कोड इथल्या कोणत्याही कामाशी जुळत नाही.', camFail: 'कॅमेरा उपलब्ध नाही.', camera: 'कॅमेरा', front: 'समोरचा', back: 'मागचा', needCam: 'उस्तादला कॅमेरा आणि मायक्रोफोन लागतो. ब्राउझरमध्ये परवानगी द्या आणि पुन्हा प्रयत्न करा.', noCam: 'कॅमेरा किंवा मायक्रोफोन सापडला नाही. फोनवर ॲप https ने उघडा.', noTasks: 'अजून कोणत्याही कामाचा व्हिडिओ बनवलेला नाही.', film: 'कामाचा व्हिडिओ बनवा', spkOn: 'आवाज स्पीकरवर. इयरफोनसाठी दाबा', spkOff: 'आवाज इयरफोनवर. स्पीकरसाठी दाबा', stopRun: 'प्रशिक्षण थांबवा' },
  te: { scan: 'QR స్కాన్ చేయండి', scanTitle: 'స్టేషన్ QR స్కాన్ చేయండి', scanHint: 'కెమెరాను స్టేషన్ కోడ్ వైపు చూపండి', cancel: 'రద్దు చేయండి', noScan: 'ఈ బ్రౌజర్ కోడ్‌లను స్కాన్ చేయలేదు. ఫోన్ కెమెరా యాప్‌తో స్టేషన్ QR స్కాన్ చేయండి, లేదా దాని లింక్‌ను ఇక్కడ పేస్ట్ చేయండి:', noMatch: 'ఈ కోడ్ ఇక్కడ ఏ పనికీ సరిపోలలేదు.', camFail: 'కెమెరా అందుబాటులో లేదు.', camera: 'కెమెరా', front: 'ముందు', back: 'వెనుక', needCam: 'ఉస్తాద్‌కు కెమెరా మరియు మైక్రోఫోన్ అవసరం. బ్రౌజర్‌లో అనుమతించి మళ్ళీ ప్రయత్నించండి.', noCam: 'కెమెరా లేదా మైక్రోఫోన్ కనబడలేదు. ఫోన్‌లో యాప్‌ను https ద్వారా తెరవండి.', noTasks: 'ఇంకా ఏ పనీ చిత్రీకరించబడలేదు.', film: 'ఒక పనిని చిత్రీకరించండి', spkOn: 'శబ్దం స్పీకర్‌లో. ఇయర్‌ఫోన్‌ల కోసం నొక్కండి', spkOff: 'శబ్దం ఇయర్‌ఫోన్‌లలో. స్పీకర్ కోసం నొక్కండి', stopRun: 'శిక్షణ ఆపండి' },
  bn: { scan: 'QR স্ক্যান করুন', scanTitle: 'স্টেশনের QR স্ক্যান করুন', scanHint: 'ক্যামেরা স্টেশনের কোডের দিকে ধরুন', cancel: 'বাতিল', noScan: 'এই ব্রাউজার কোড স্ক্যান করতে পারে না। ফোনের ক্যামেরা অ্যাপ দিয়ে স্টেশনের QR স্ক্যান করুন, বা তার লিংক এখানে দিন:', noMatch: 'এই কোড এখানকার কোনো কাজের সঙ্গে মেলেনি।', camFail: 'ক্যামেরা পাওয়া যাচ্ছে না।', camera: 'ক্যামেরা', front: 'সামনের', back: 'পিছনের', needCam: 'উস্তাদের ক্যামেরা আর মাইক্রোফোন লাগবে। ব্রাউজারে অনুমতি দিয়ে আবার চেষ্টা করুন।', noCam: 'ক্যামেরা বা মাইক্রোফোন পাওয়া যায়নি। ফোনে অ্যাপটি https দিয়ে খুলুন।', noTasks: 'এখনও কোনো কাজের ভিডিও করা হয়নি।', film: 'একটি কাজের ভিডিও করুন', spkOn: 'শব্দ স্পিকারে। ইয়ারফোনের জন্য চাপুন', spkOff: 'শব্দ ইয়ারফোনে। স্পিকারের জন্য চাপুন', stopRun: 'প্রশিক্ষণ থামান' },
};
for (const [l, words] of Object.entries(TX)) Object.assign(T[l], words);
const VOICE = { en: 'en-IN', hi: 'hi-IN', ta: 'ta-IN', mr: 'mr-IN', te: 'te-IN', bn: 'bn-IN' };

const shell = (title, body, wide = false) => `<div class="stripe"></div><div class="page ${wide ? 'wide' : ''}">
  <div class="top"><a class="back" href="#/" aria-label="Back to home">←</a><h1>${esc(title)}</h1></div><div class="stack">${body}</div></div>`;
const statusChip = p => p.status === 'ready' ? '<span class="chip good">Ready</span>' : p.status === 'failed' ? '<span class="chip bad">Failed</span>'
  : p.status === 'waiting' ? '<span class="chip wait">Needs your answer</span>' : '<span class="chip wait">Processing</span>';
const keyNotice = () => S.hasKey ? '' : `<div class="notice">The server has no Gemini API key yet, so filming and coaching will not work. Add <b>GEMINI_API_KEY</b> to the <b>.env</b> file and restart the server.</div>`;

// ---------- task search ----------
const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
// Wires a search box to the server's task search; render(results, query) draws them. A slow, older answer never
// overwrites a newer one. Runs once straight away with whatever is in the box.
function wireSearch(input, lang, render) {
  let n = 0;
  const run = async () => {
    const my = ++n, q = input.value.trim();
    try { const { results } = await api(`search?q=${encodeURIComponent(q)}&lang=${lang()}`); if (my === n) render(results, q); } catch {}
  };
  input.addEventListener('input', debounce(run));
  run();
}
const resultRow = r => `<div class="row"><a class="grow" href="#/p/${r.id}"><strong>${esc(r.title)}</strong>
  <span class="muted small">${r.local && r.local !== r.title ? esc(r.local) + ' · ' : ''}${esc(r.snippet || `${r.steps} steps`)}</span></a>
  <a class="btn sm" href="#/train/${r.id}">Coach</a></div>`;

// Shows a question from the server ("switch model?") as buttons in box; resolves to the chosen option's key.
const askUser = (box, q) => new Promise(resolve => {
  box.innerHTML = `<p class="ask-q">${esc(q.text)}</p><div class="ask-btns">${Object.entries(q.options).map(([k, label], i) =>
    `<button type="button" class="btn sm ${i === 0 ? 'primary' : k === 'stop' ? 'danger' : ''}" data-k="${esc(k)}">${esc(label)}</button>`).join('')}</div>`;
  box.hidden = false;
  box.querySelector('button').focus();
  box.querySelectorAll('button').forEach(b => b.onclick = () => { box.hidden = true; resolve(b.dataset.k); });
});

// ---------- earcon chimes & haptics ----------
// Instant audio and vibration cues for noisy shop floors when looking away from the screen.
// Pass the coach's already-unlocked audio context where there is one: phones (iPhones especially) often refuse to play
// from a new one that wasn't started by a tap.
function playEarcon(kind, shared) {
  try {
    const ctx = shared || new (window.AudioContext || window.webkitAudioContext)();
    const now = ctx.currentTime;
    if (kind === 'step' || kind === 'complete') {
      // Pleasant rising two-tone chime (587 Hz D5 -> 880 Hz A5)
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.setValueAtTime(880, now + 0.1);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (kind === 'complete' ? 0.45 : 0.3));
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.45);
      navigator.vibrate?.([60, 40, 90]);
    } else if (kind === 'error') {
      // Low dual warning buzzer (220 Hz A3 -> 180 Hz)
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.setValueAtTime(175, now + 0.12);
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.35);
      navigator.vibrate?.([150, 60, 150]);
    }
    if (!shared) setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch {}
}

// ---------- QR generator & camera scanner ----------
function renderQrSvg(url, dim = 200) {
  try {
    if (typeof qrcode === 'undefined') return '';
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createSvgTag(5, 8); // cell size, margin
  } catch (e) {
    return `<p class="muted small">${esc(url)}</p>`;
  }
}

// Scans for QR code using device camera via native BarcodeDetector or returns null if unsupported
async function startQrScanner(t, onDetected, onCancel) {
  if (!('BarcodeDetector' in window)) { // iPhones and most desktop browsers: their own camera app opens the QR link directly
    const manual = prompt(t.noScan);
    if (manual) onDetected(manual);
    else onCancel?.();
    return;
  }
  const modal = document.createElement('div');
  modal.className = 'qr-modal';
  modal.innerHTML = `<h2>${esc(t.scanTitle)}</h2><p class="muted small" style="margin-bottom:12px;color:#eee">${esc(t.scanHint)}</p>
    <div style="position:relative;display:grid;place-items:center"><video autoplay playsinline muted></video><div class="qr-reticle"></div></div>
    <button class="btn sm" id="closeQr" style="margin-top:16px">${esc(t.cancel)}</button>`;
  document.body.appendChild(modal);

  const video = modal.querySelector('video'), closeBtn = modal.querySelector('#closeQr');
  let stream, stopped = false;
  const detector = new BarcodeDetector({ formats: ['qr_code'] });

  const stop = () => {
    stopped = true;
    if (stream) stream.getTracks().forEach(t => t.stop());
    modal.remove();
    window.removeEventListener('hashchange', stop);
  };
  closeBtn.onclick = () => { stop(); onCancel?.(); };
  window.addEventListener('hashchange', stop); // the Android back button must not leave the camera running

  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = stream;
    await new Promise(res => { video.onloadedmetadata = () => res(video.play()); });

    const loop = async () => {
      if (stopped) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length > 0) {
          playEarcon('step');
          stop();
          return onDetected(codes[0].rawValue);
        }
      } catch {}
      setTimeout(loop, 200); // five looks a second is plenty, and spares a cheap phone's battery
    };
    loop();
  } catch (err) {
    stop();
    alert(t.camFail);
    onCancel?.();
  }
}

// ---------- router ----------
async function route() {
  cleanup?.(); cleanup = null;
  try { S = await api('state'); } catch (e) { app.innerHTML = `<div class="page"><p class="boot">Cannot reach the Ustaad server. ${esc(e.message)}</p></div>`; return; }
  if (!S.level) return codeForm('Enter the access code', 'Ask your supervisor for the code for this plant.', 'Open');
  const [hashPath, hashQuery] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, arg] = hashPath.split('/');
  const qParams = new URLSearchParams(hashQuery || location.search);
  ({ capture, p: procedure, train, supervisor }[name] || home)(arg, qParams);
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

function codeForm(title, hint, button, backTo) {
  app.innerHTML = `<div class="stripe"></div><div class="page"><div class="hero"><h1>Ustaad<span>उस्ताद</span></h1></div>
    <form class="card stack"><h2>${esc(title)}</h2><p class="muted">${esc(hint)}</p>
    <input type="password" inputmode="numeric" autocomplete="off" aria-label="${esc(title)}" required>
    <p class="notice bad" hidden></p><button class="btn primary block">${esc(button)}</button>
    ${backTo ? `<a class="btn block" href="${backTo}">Back</a>` : ''}</form></div>`;
  $('input').focus();
  $('form').onsubmit = async e => {
    e.preventDefault();
    try { await api('login', { json: { code: $('input').value } }); route(); }
    catch (err) { const n = $('.notice'); n.hidden = false; n.textContent = err.message; }
  };
}

// ---------- home ----------
function home() {
  const ready = S.procedures.filter(p => p.status === 'ready').length;
  app.innerHTML = `<div class="stripe"></div><div class="page">
    <div class="hero"><h1>Ustaad<span>उस्ताद</span></h1><p>Your best worker, coaching every new hire. Live, in their own language.</p></div>
    <div class="stack">${keyNotice()}
    ${ready ? `<div class="card stack" role="search"><label for="hq">Find a task</label>
      <input type="search" id="hq" placeholder="Task, tool or step, any language" autocomplete="off"><div id="hres"></div></div>` : ''}
    <nav class="roles">
      <a class="role" href="#/capture"><span class="num">01</span><div><h2>Film a task</h2><p>Senior operator: show it once, explain it aloud.</p></div><span class="go">→</span></a>
      <a class="role main" href="#/train"><span class="num">02</span><div><h2>Get coached</h2><p>Trainee: be talked through it, step by step. ${ready ? `${ready} task${ready > 1 ? 's' : ''} ready.` : ''}</p></div><span class="go">→</span></a>
      <a class="role" href="#/supervisor"><span class="num">03</span><div><h2>Supervisor</h2><p>See who is certified, sign off, export records.</p></div><span class="go">→</span></a>
    </nav></div></div>`;
  if ($('#hq')) wireSearch($('#hq'), () => store.get('lang'), (r, q) => {
    $('#hres').innerHTML = !q ? '' : r.length ? r.slice(0, 8).map(resultRow).join('') : '<p class="muted">No task matches that search.</p>';
  });
}

// ---------- 1. capture ----------
// Deleting a task needs the supervisor PIN; with only the trainee code it opens the PIN screen instead.
async function deleteProc(id) {
  const title = S.procedures.find(p => p.id === id)?.title || 'this task';
  if (S.level < 2) { if (confirm('Deleting a task needs the supervisor PIN. Enter it now?')) location.hash = '#/supervisor'; return; }
  if (!confirm(`Delete "${title}"? Its steps, pictures and translations go too. Training records are kept.`)) return;
  try { await api(`procedures/${id}`, { method: 'DELETE' }); } catch (e) { alert(e.message); }
  route();
}

function capture() {
  let alive = true; cleanup = () => { alive = false; };
  app.innerHTML = shell('Film a task', `${keyNotice()}
    <form class="card stack" id="f">
      <div><label for="title">Task name</label><input type="text" id="title" maxlength="120" placeholder="e.g. Crimping the 6-pin connector"></div>
      <div class="drop">
        <strong id="picked">Record or choose a video</strong><span class="muted small">Do the task at normal speed and say what you are doing, in any language. Keep it under 5 minutes.</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
          <label class="btn line"><input type="file" id="video" accept="video/*">Choose from files</label>
          <label class="btn line"><input type="file" id="cam" accept="video/*" capture="environment">Record with camera</label>
        </div></div>
      <div>
        <label for="yt">${S.youtube ? 'Or find a YouTube video' : 'Or paste a YouTube link'}</label>
        <div style="display:flex;gap:6px">
          <input type="text" id="yt" inputmode="url" autocomplete="off" placeholder="${S.youtube ? 'Paste link or type to search YouTube…' : 'https://www.youtube.com/watch?v=…'}">
          ${S.youtube ? '<button type="button" class="btn sm line" id="btnYtSearch" style="flex:none">Search</button>' : ''}
        </div>
        <div id="ytBox" class="yt-results" hidden></div>
        <p class="muted small" style="margin-top:6px">The video must be public: Gemini can't open unlisted or private videos. For those, download the video and choose it from files above. Gemini watches links on YouTube, so step pictures are not added.</p>
      </div>
      <fieldset class="models" id="models"><legend>Gemini models to try</legend><p class="muted small">Loading models…</p></fieldset>
      <button class="btn primary block">Build the procedure</button>
    </form>
    <div class="card stack" id="confirm" hidden></div>
    <div class="card stack" id="work" hidden><h2 id="stage">Uploading</h2><div class="bar"><i></i></div>
      <div class="ask" id="ask" hidden></div><p class="muted small">Keep this screen open. This usually takes a minute or two.</p></div>
    <p class="notice bad" id="err" hidden></p>
    <div class="card stack"><h2>Procedures</h2>
      ${S.procedures.length ? '<input type="search" id="cq" placeholder="Search procedures" aria-label="Search procedures" autocomplete="off">' : ''}
      <div id="plist"></div></div>`);

  const del = id => `<button type="button" class="btn sm danger" data-delproc="${id}">Delete</button>`;
  const allRows = () => S.procedures.length ? S.procedures.map(p => `
    <div class="row"><a class="grow" href="#/p/${p.id}"><strong class="wrap">${esc(p.title)}</strong><span class="muted small">${esc(p.status === 'ready' ? new Date(p.created).toLocaleDateString() : p.stage)}</span></a>${statusChip(p)}${del(p.id)}</div>`).join('')
    : '<p class="muted">None yet. Film the first one above.</p>';
  const wireDelete = () => $('#plist').querySelectorAll('[data-delproc]').forEach(b => b.onclick = () => deleteProc(b.dataset.delproc));
  $('#plist').innerHTML = allRows(); wireDelete();
  if ($('#cq')) wireSearch($('#cq'), () => '', (r, q) => {
    $('#plist').innerHTML = !q ? allRows() : r.length ? r.map(x => `<div class="row"><a class="grow" href="#/p/${x.id}"><strong class="wrap">${esc(x.title)}</strong>
      <span class="muted small">${esc(x.snippet || `${x.steps} steps`)}</span></a><span class="chip good">Ready</span>${del(x.id)}</div>`).join('') : '<p class="muted">No procedure matches that search.</p>';
    wireDelete();
  });

  // The models this key can use, best first. The person ticks one or more; the last choice is remembered on this device.
  const TIER_NOTE = { pro: 'Pro: most thorough, slowest', flash: 'Flash: balanced', 'flash-lite': 'Flash-Lite: fastest, usually least busy' };
  api('models').then(({ models, preferred, error }) => {
    const box = $('#models');
    if (!alive || !box) return;
    if (!models.length) { box.innerHTML = `<legend>Gemini models</legend><p class="muted small">${esc(error || 'No models listed.')} The default model and its backups will be used.</p>`; return; }
    const saved = store.get('models').split(',').filter(n => models.some(m => m.name === n));
    const start = Math.max(0, models.findIndex(m => m.name === preferred));
    const on = new Set(saved.length ? saved : models.slice(start, start + 3).map(m => m.name));
    box.innerHTML = `<legend>Gemini models to try, best first</legend>
      <p class="muted small">Tick one or more. Ustaad starts with the best one you tick, and asks you before switching if it's busy.</p>
      ${models.map((m, i) => `<label class="model"><input type="checkbox" value="${esc(m.name)}" ${on.has(m.name) ? 'checked' : ''}>
        <span class="grow"><strong>${esc(m.name)}</strong><span class="muted small">${esc(TIER_NOTE[m.tier] || m.tier)}</span></span>
        ${i === 0 ? '<span class="chip info">Best</span>' : ''}</label>`).join('')}`;
  }).catch(() => {});
  const chosen = () => [...app.querySelectorAll('#models input:checked')].map(i => i.value);
  const confirmModels = models => new Promise(resolve => {
    const c = $('#confirm');
    c.innerHTML = `<h2>Use these models?</h2><p>Ustaad will write the procedure with <b>${esc(models[0])}</b>.
      ${models.length > 1 ? `If it's busy, it will ask you before switching to ${models.slice(1).map(m => `<b>${esc(m)}</b>`).join(', then ')}.` : 'If it is busy, it will ask you what to do.'}</p>
      <div class="ask-btns"><button type="button" class="btn primary" data-a="1">Continue</button><button type="button" class="btn" data-a="">Change models</button></div>`;
    $('#f').hidden = true; c.hidden = false;
    c.querySelector('button').focus();
    c.querySelectorAll('button').forEach(b => b.onclick = () => { c.hidden = true; if (!b.dataset.a) $('#f').hidden = false; resolve(!!b.dataset.a); });
  });

  // Two inputs: one opens the file picker, one opens the camera. Only one video is kept at a time.
  const pickedFile = () => $('#video').files[0] || $('#cam').files[0];
  const clearVideo = () => { $('#video').value = ''; $('#cam').value = ''; $('#picked').textContent = 'Record or choose a video'; };
  ['#video', '#cam'].forEach((sel, i, all) => $(sel).onchange = e => {
    const f = e.target.files[0];
    if (f) { $(all[1 - i]).value = ''; $('#picked').textContent = `${f.name} (${(f.size / 1e6).toFixed(0)} MB)`; $('#yt').value = ''; }
  });
  $('#yt').oninput = () => { if ($('#yt').value.trim() && pickedFile()) clearVideo(); };

  const btnYt = $('#btnYtSearch');
  if (btnYt) btnYt.onclick = async () => {
    const q = $('#yt').value.trim() || $('#title').value.trim();
    if (!q) return $('#yt').focus();
    btnYt.disabled = true; btnYt.textContent = 'Searching…';
    const box = $('#ytBox');
    try {
      const { videos } = await api(`youtube?q=${encodeURIComponent(q)}`);
      if (!videos || !videos.length) {
        box.hidden = false;
        box.innerHTML = '<p class="muted small">No YouTube results found for that search.</p>';
      } else {
        box.hidden = false;
        box.innerHTML = videos.map(v => `
          <div class="yt-item" data-url="${esc(v.url)}" data-title="${esc(v.title)}">
            <img class="yt-thumb" src="https://i.ytimg.com/vi/${esc(v.id)}/hqdefault.jpg" alt="" loading="lazy">
            <div><div class="yt-title">${esc(v.title)}</div><div class="yt-channel">${esc(v.channel)}${v.duration ? ' · ' + esc(v.duration) : ''}</div></div>
            <button type="button" class="btn sm line" style="min-height:32px;padding:0 8px;font-size:12px">Pick</button>
          </div>`).join('');
        box.querySelectorAll('.yt-item').forEach(el => el.onclick = () => {
          $('#yt').value = el.dataset.url;
          if (!$('#title').value.trim()) $('#title').value = el.dataset.title;
          clearVideo();
          box.hidden = true;
        });
      }
    } catch (e) {
      box.hidden = false;
      box.innerHTML = `<p class="notice bad small">${esc(e.message)}</p>`;
    } finally {
      btnYt.disabled = false; btnYt.textContent = 'Search';
    }
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const file = pickedFile(), link = $('#yt').value.trim(), stage = t => { $('#stage').textContent = t; }, bar = f => { $('#work .bar i').style.width = `${Math.round(f * 100)}%`; };
    const models = chosen(), fail = t => { $('#err').hidden = false; $('#err').textContent = t; };
    if (!file && !link) return fail('Choose a video or paste a YouTube link.');
    if ($('#models input') && !models.length) return fail('Tick at least one Gemini model.');
    $('#err').hidden = true;
    if (models.length) { store.set('models', models.join(',')); if (!await confirmModels(models)) return; }
    $('#f').hidden = true; $('#work').hidden = false;
    try {
      const path = `procedures?title=${encodeURIComponent($('#title').value)}&models=${encodeURIComponent(models.join(','))}`;
      const { id } = link ? (stage('Sending the link to Gemini'), await api(path, { json: { youtube: link } }))
        : await upload(path, file, f => { bar(f * 0.5); stage(`Uploading ${Math.round(f * 100)}%`); });
      bar(0.55);
      let p;
      while (alive) {
        p = await api(`procedures/${id}`);
        if (p.status === 'waiting' && p.question) { // a model was busy: the person decides what happens next
          stage('Your choice is needed');
          const choice = await askUser($('#ask'), p.question);
          if (!alive) return;
          await api(`procedures/${id}/answer`, { json: { choice } }).catch(() => {});
          continue;
        }
        if (p.status !== 'processing' && p.status !== 'waiting') break;
        stage(p.stage || 'Working'); await sleep(2500);
      }
      if (!alive) return;
      if (p.status === 'failed') throw new Error(p.stage);
      if (file) await extractFrames(file, p, (i, n) => { stage(`Picking key frames ${i}/${n}`); bar(0.75 + 0.25 * i / n); });
      if (alive) location.hash = `#/p/${id}`;
    } catch (err) {
      if (!alive) return;
      $('#work').hidden = true; $('#f').hidden = false; $('#err').hidden = false; $('#err').textContent = err.message;
    }
  };
}

// fetch() cannot report upload progress, and a factory video over mobile data needs it.
function upload(path, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/' + path);
    x.setRequestHeader('content-type', file.type || 'video/mp4');
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let b = {}; try { b = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(b) : reject(new Error(b.error || `Upload failed (${x.status})`)); };
    x.onerror = () => reject(new Error('Upload failed. Check the connection and try again.'));
    x.send(file);
  });
}

// Grabs one picture per step from the video the operator just picked, at the second Gemini chose.
// ponytail: done in the browser, so it only happens while the uploader keeps the page open. Use ffmpeg on the server to make it unconditional.
async function extractFrames(file, p, onProgress) {
  const v = document.createElement('video'), url = URL.createObjectURL(file), cv = document.createElement('canvas');
  const wait = ev => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout')), 5000); v.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true }); });
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await wait('loadeddata');
    cv.width = 640; cv.height = Math.round(640 * v.videoHeight / v.videoWidth) || 480;
    for (let i = 0; i < p.steps.length; i++) {
      v.currentTime = Math.min(Math.max(0, p.steps[i].key_frame_seconds || 0), Math.max(0, v.duration - 0.2));
      await wait('seeked');
      cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.8));
      await fetch(`/api/procedures/${p.id}/frames/${i + 1}`, { method: 'PUT', body: blob });
      onProgress(i + 1, p.steps.length);
    }
  } catch (e) { console.warn('Key frames skipped:', e.message); } // the procedure still works without pictures
  finally { URL.revokeObjectURL(url); }
}

async function procedure(id) {
  let p;
  try { p = await api(`procedures/${id}`); } catch (e) { app.innerHTML = shell('Procedure', `<p class="notice bad">${esc(e.message)}</p>`); return; }
  if (p.status !== 'ready') {
    app.innerHTML = shell(p.title, `<div class="card stack">${statusChip(p)}${p.question ? '' : `<p>${esc(p.stage)}</p>`}<div class="ask" id="ask" hidden></div></div>
      ${S.level >= 2 ? '<button class="btn danger" id="del">Delete</button>' : ''}`);
    if (p.question) askUser($('#ask'), p.question).then(async choice => { await api(`procedures/${id}/answer`, { json: { choice } }).catch(() => {}); route(); });
    else if (p.status === 'processing' || p.status === 'waiting') { const t = setTimeout(route, 3000); cleanup = () => clearTimeout(t); }
  } else {
    // A printed code must point somewhere a phone can reach: PUBLIC_URL when set, else the address this page was opened on.
    const link = `${S.publicUrl || location.origin}/app#/train?proc=${p.id}`, localOnly = !S.publicUrl && /^(localhost|127\.|\[::1\])/.test(location.hostname);
    app.innerHTML = shell(p.title, `
      <div class="card stack"><div><label>Safety gear</label><div class="chips">${p.safety_gear.length ? p.safety_gear.map(g => `<span class="chip info">${esc(g)}</span>`).join('') : '<span class="muted">None listed</span>'}</div></div>
        ${p.model ? `<p class="small muted">Written by ${esc(p.model)}</p>` : ''}
        ${p.source ? `<p class="small muted">Written from <a href="${esc(p.source)}" target="_blank" rel="noopener noreferrer">this YouTube video ↗</a></p>` : ''}
        ${p.version > 1 ? `<p class="small muted">Version ${p.version}: reworded from trainees' mistakes (see Changes below)</p>` : ''}
        <a class="btn primary block" href="#/train/${p.id}">Coach someone on this</a>
      </div>
      <div class="card"><h2>${p.steps.length} steps</h2><ol class="steps">${p.steps.map((s, i) => `<li>
        ${p.frames[i] ? `<img class="shot" src="/frames/${p.id}/${i + 1}.jpg" alt="Step ${i + 1} key frame" loading="lazy">` : '<div class="shot none"></div>'}
        <div><h3>${esc(s.instruction)}</h3>
          ${s.tools?.length ? `<p class="meta">Tools: ${esc(s.tools.join(', '))}</p>` : ''}
          ${s.quality_check ? `<p class="meta">Check: ${esc(s.quality_check)}</p>` : ''}
          ${s.safety_warning ? `<p class="warn">⚠ ${esc(s.safety_warning)}</p>` : ''}</div></li>`).join('')}</ol></div>
      <div class="card station" id="stationCard">
        <div class="station-head"><div><h2>Put it on the station</h2>
          <p class="muted small">Print this card for the workbench. A trainee scans it with any phone camera and training starts on this task.</p></div></div>
        <div class="station-body">
          <div class="qr-tile">${renderQrSvg(link)}<strong>${esc(p.title)}</strong><span>Scan to start training</span></div>
          ${localOnly ? `<p class="notice wait small no-print">This code points to ${esc(location.host)}, which a phone can't open. Open the app through its public link before printing.</p>` : ''}
          <div class="station-actions no-print">
            <button type="button" class="btn sm primary" id="printQr">Print card</button>
            <button type="button" class="btn sm" id="copyQr">Copy link</button>
            <a class="btn sm" href="/light.html?proc=${p.id}" target="_blank" rel="noopener">Station light ↗</a>
          </div>
        </div>
      </div>
      ${p.history?.length ? `<div class="card"><h2>Changes</h2>${p.history.slice().reverse().map(h => `<div class="row"><div class="grow">
        <strong>Version ${h.version} · step ${h.step}</strong><span class="muted small">${esc(new Date(h.at).toLocaleDateString())} · approved by ${esc(h.by)}</span>
        <p class="small muted" style="margin-top:6px"><s>${esc(h.before)}</s></p><p class="small">${esc(h.after)}</p></div></div>`).join('')}</div>` : ''}
      ${S.level >= 2 ? '<button class="btn danger" id="del">Delete this procedure</button>' : ''}`);
    $('#printQr').onclick = () => window.print();
    $('#copyQr').onclick = e => { navigator.clipboard?.writeText(link).then(() => { e.target.textContent = 'Copied!'; }, () => prompt('Copy this link:', link)); };
  }
  const del = $('#del');
  if (del) del.onclick = async () => { if (confirm(`Delete "${p.title}"? Past training records are kept.`)) { await api(`procedures/${id}`, { method: 'DELETE' }); location.hash = '#/capture'; } };
}

// ---------- 2. train ----------
function train(preselect, qParams = new URLSearchParams()) {
  const ready = S.procedures.filter(p => p.status === 'ready');
  // Allow station QR / link overrides: ?proc=PROC_ID&lang=LANG&worker=NAME
  const queryProc = qParams.get('proc') || preselect;
  const queryLang = qParams.get('lang');
  const queryWorker = qParams.get('worker');
  if (queryLang && NATIVE[queryLang]) store.set('lang', queryLang);
  if (queryWorker) store.set('worker', queryWorker);

  let lang = store.get('lang') || 'hi', sel = ready.some(p => p.id === queryProc) ? queryProc : '', query = '', userPicked = !!sel;
  const draw = () => {
    const t = T[lang], name = $('#name')?.value ?? store.get('worker');
    app.innerHTML = shell(t.start, `${keyNotice()}${ready.length ? `
      <form class="card stack" id="f">
        <div><label>${t.lang}</label><div class="langs">${Object.keys(NATIVE).map(l => `<button type="button" data-l="${l}" aria-pressed="${l === lang}">${NATIVE[l]}</button>`).join('')}</div></div>
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
            <label for="tq" style="margin:0">${t.task}</label>
            <button type="button" class="btn sm" id="btnScanQr" style="min-height:34px;padding:0 10px;font-size:13px">${esc(t.scan)}</button>
          </div>
          <input type="search" id="tq" placeholder="${esc(t.search)}" autocomplete="off" value="${esc(query)}">
          <div class="pick" id="tres" role="listbox" aria-label="${esc(t.task)}"></div>
        </div>
        <div><label for="name">${t.name}</label><input type="text" id="name" list="workers" maxlength="80" required autocomplete="off" value="${esc(name)}">
          <datalist id="workers">${S.workers.map(w => `<option value="${esc(w)}">`).join('')}</datalist></div>
        <p class="notice bad" id="err" hidden></p>
        <button class="btn primary block" id="go">${t.start}</button>
      </form>` : `<div class="card stack"><p>${esc(t.noTasks)}</p><a class="btn primary block" href="#/capture">${esc(t.film)}</a></div>`}`);
    app.querySelectorAll('.langs button').forEach(b => b.onclick = () => { lang = b.dataset.l; store.set('lang', lang); draw(); });
    const btnScan = $('#btnScanQr');
    if (btnScan) btnScan.onclick = () => {
      startQrScanner(t, code => {
        // Parse raw QR data: could be a full URL like .../app#/train?proc=ID&lang=LANG or just an ID
        try {
          const urlMatch = code.match(/proc=([^&]+)/);
          const langMatch = code.match(/lang=([^&]+)/);
          const targetId = urlMatch ? decodeURIComponent(urlMatch[1]) : code.trim();
          if (langMatch && NATIVE[langMatch[1]]) { lang = langMatch[1]; store.set('lang', lang); }
          if (targetId && ready.some(p => p.id === targetId)) {
            sel = targetId; userPicked = true; draw();
          } else {
            alert(t.noMatch);
          }
        } catch {
          alert(t.noMatch);
        }
      });
    };
    // Up to 8 matching tasks as choices. While searching, the best match is picked unless the person picks another.
    if ($('#tq')) wireSearch($('#tq'), () => lang, (r, q) => {
      query = q;
      if (!sel || !userPicked || (q && !r.some(x => x.id === sel))) sel = r[0]?.id || sel;
      const list = r.slice(0, 8), picked = ready.find(p => p.id === sel);
      $('#tres').innerHTML = (list.length ? list.map(x => `<button type="button" class="pick-item" role="option" aria-selected="${x.id === sel}" data-id="${x.id}">
          <strong>${esc(x.local || x.title)}</strong><span class="muted small">${x.local && x.local !== x.title ? esc(x.title) + ' · ' : ''}${esc(x.snippet || `${x.steps} ${t.step}`)}</span></button>`).join('')
        : `<p class="muted">${esc(t.none)}</p>`) + (picked && !list.some(x => x.id === sel) ? `<p class="small muted">✓ ${esc(picked.title)}</p>` : '');
      app.querySelectorAll('.pick-item').forEach(b => b.onclick = () => {
        sel = b.dataset.id; userPicked = true;
        app.querySelectorAll('.pick-item').forEach(x => x.setAttribute('aria-selected', String(x === b)));
      });
    });
    if ($('#f')) $('#f').onsubmit = async e => {
      e.preventDefault();
      const go = $('#go'), worker = $('#name').value.trim(), procId = sel;
      if (!procId) { $('#err').hidden = false; $('#err').textContent = t.none; return; }
      // Audio must be unlocked inside the tap, before any waiting.
      const ctx = new AudioContext();
      window.speechSynthesis?.speak(new SpeechSynthesisUtterance('')); // unlocks the phone's voice for guided mode
      go.disabled = true; go.textContent = t.preparing; store.set('worker', worker);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: camera(), audio: audioIn(store.get('speaker') !== '0') });
        try {
          const [proc, run] = await Promise.all([api(`procedures/${procId}?lang=${lang}`), api('runs', { json: { procId, worker, lang } })]);
          await coach({ ctx, stream, proc, runId: run.id, lang });
        } catch (err) { stream.getTracks().forEach(tr => tr.stop()); throw err; }
      } catch (err) {
        ctx.close().catch(() => {});
        go.disabled = false; go.textContent = t.start;
        $('#err').hidden = false;
        $('#err').textContent = err.name === 'NotAllowedError' ? t.needCam
          : err.name === 'NotFoundError' || !navigator.mediaDevices ? t.noCam : err.message;
      }
    };
  };
  draw();
}

const camera = () => ({ facingMode: store.get('facing') || 'user', width: { ideal: 1280 } });
// Phones treat a microphone with echo cancellation as a phone call and play the coach through the earpiece.
// Speaker mode (the default: the phone is on a stand) turns it off; the coach then can't hear itself because the
// mic sends silence while the coach is talking (see the mic below). Earpiece mode is for earphones.
const audioIn = speaker => ({ echoCancellation: !speaker, noiseSuppression: true, autoGainControl: true });

async function coach({ ctx, stream, proc, runId, lang }) {
  const t = T[lang], n = proc.steps.length, text = i => proc.local?.steps[i] || proc.steps[i];
  let cur = 0, errors = 0, shown = 0, playAt = 0, finished = false, over = false, guided = false, showTimer, wake, frames, orbTimer;
  const sources = new Set();

  app.innerHTML = `<div class="coach">
    <video autoplay playsinline muted></video>
    <div class="c-top"><div class="segs">${proc.steps.map(() => '<i></i>').join('')}</div><span class="c-count"></span><span class="c-errs" hidden></span>
      <button class="c-btn" id="spk"></button><label class="c-cam">${esc(t.camera)}<select id="facing"><option value="user">${esc(t.front)}</option><option value="environment">${esc(t.back)}</option></select></label><button class="c-btn" id="stop" aria-label="${esc(t.stopRun)}">✕</button></div>
    <div class="c-bottom"><div class="c-voice"><span class="orb"></span><p class="c-caption">${t.connecting}</p></div>
      <div class="c-card"></div>
      <div class="c-guided" hidden><button class="btn" data-tap="flag_error">✗ ${esc(t.bad)}</button><button class="btn primary" data-tap="next_step">✓ ${esc(t.ok)}</button></div></div></div>`;
  const root = $('.coach'), video = $('video'), caption = $('.c-caption'), orb = $('.orb');

  // Guided mode (no AI coach): the phone reads each step aloud and the trainee taps when it is done or went wrong.
  // Only a voice that speaks this language: an English fallback reads Hindi/Tamil script as noise. No voice = the caption alone.
  const say = words => {
    const tts = window.speechSynthesis; if (!tts) return; tts.cancel();
    const own = tts.getVoices().filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang));
    const voice = own.find(v => /google/i.test(v.name)) || own.find(v => /in$/i.test(v.lang)) || own[0];
    if (!voice) return;
    const u = new SpeechSynthesisUtterance(words.replace(/\s*[—–]\s*/g, ', ')); u.voice = voice; u.lang = voice.lang; u.rate = 0.95; tts.speak(u);
  };
  const sayStep = i => { const s = text(i); caption.textContent = s.instruction; say(`${t.step} ${i + 1}. ${s.instruction} ${s.safety_warning || ''}`); };
  app.querySelectorAll('[data-tap]').forEach(b => b.onclick = () => {
    if (ws.readyState !== 1) return;
    ws.send(JSON.stringify({ type: 'tap', name: b.dataset.tap }));
    app.querySelectorAll('[data-tap]').forEach(x => { x.disabled = true; setTimeout(() => { x.disabled = false; }, 1200); }); // no double taps
  });
  $('.c-card').onclick = () => guided && sayStep(shown);
  const setVideo = () => { video.srcObject = stream; video.classList.toggle('mirror', (store.get('facing') || 'user') !== 'environment'); };
  setVideo();

  function drawStep(i) {
    shown = i;
    const s = text(i), card = $('.c-card');
    card.innerHTML = `${proc.frames[i] ? `<img src="/frames/${proc.id}/${i + 1}.jpg" alt="">` : `<div class="ph">${i + 1}</div>`}
      <div><span class="lbl">${t.step} ${i + 1}/${n}</span><h2>${esc(s.instruction)}</h2>${s.safety_warning ? `<p class="warn">⚠ ${esc(s.safety_warning)}</p>` : ''}</div>`;
    card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap');
  }
  function drawProgress() {
    root.querySelectorAll('.segs i').forEach((el, i) => { el.className = i < cur ? 'done' : i === cur ? 'cur' : ''; });
    $('.c-count').textContent = `${Math.min(cur + 1, n)}/${n}`;
    $('.c-errs').hidden = !errors; $('.c-errs').textContent = `✗ ${errors}`;
  }
  const flash = kind => { root.classList.add(`flash-${kind}`); setTimeout(() => root.classList.remove(`flash-${kind}`), 900); };
  drawStep(0); drawProgress();

  function end(title, msg, good) {
    if (over) return; over = true;
    stopAll();
    root.insertAdjacentHTML('beforeend', `<div class="c-over"><div>${good ? '<div class="tick">✓</div>' : ''}<h1>${esc(title)}</h1><p>${esc(msg)}</p>
      <a class="btn primary" href="#/">${t.finish}</a></div></div>`);
    $('.c-over a').onclick = e => { e.preventDefault(); location.hash === '#/' ? route() : (location.hash = '#/'); };
  }

  // --- audio out: 24 kHz 16-bit mono chunks, queued back to back ---
  function play(buf) {
    const pcm = new Int16Array(buf, 0, buf.byteLength >> 1), b = ctx.createBuffer(1, pcm.length, 24000), ch = b.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination);
    playAt = Math.max(playAt, ctx.currentTime + 0.04); src.start(playAt); playAt += b.duration;
    sources.add(src); src.onended = () => sources.delete(src);
  }
  const hush = () => { sources.forEach(s => { try { s.stop(); } catch {} }); sources.clear(); playAt = 0; };

  // --- socket ---
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/coach?run=${runId}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return play(e.data);
    const m = JSON.parse(e.data);
    if (m.type === 'ready') { cur = m.cur; drawProgress(); if (caption.textContent === t.connecting) caption.textContent = ''; }
    if (m.type === 'caption') caption.textContent = m.text.slice(-220); // the coach's whole reply so far
    if (m.type === 'interrupted') { hush(); caption.textContent = ''; } // also used to drop an off-task reply
    if (m.type === 'status') caption.textContent = t.connecting;
    if (m.type === 'guided') { guided = true; cur = m.cur; drawProgress(); drawStep(cur); $('.c-guided').hidden = false; sayStep(cur); }
    if (m.type === 'step' || m.type === 'complete') {
      cur = m.cur; flash('good'); playEarcon(m.type, ctx); drawProgress(); clearTimeout(showTimer);
      if (cur < n) { drawStep(cur); if (guided) sayStep(cur); }
    }
    if (m.type === 'error') {
      errors++; flash('bad'); playEarcon('error', ctx); drawProgress();
      if (guided) sayStep(cur);
    }
    if (m.type === 'card') { drawStep(m.step - 1); clearTimeout(showTimer); showTimer = setTimeout(() => shown !== cur && cur < n && drawStep(cur), 10000); }
    if (m.type === 'complete') {
      finished = true;
      if (guided) { $('.c-guided').hidden = true; say(`${t.done} ${t.doneMsg}`); }
      waitForSilence().then(() => end(t.done, t.doneMsg, true));
    }
    if (m.type === 'fatal') end(t.stopped, m.text, false);
  };
  ws.onclose = () => { if (!finished) end(t.stopped, `${t.step} ${Math.min(cur + 1, n)}/${n}`, false); };
  // Let the coach finish its goodbye before the done screen covers it, but never wait more than 20 s.
  const talking = () => playAt > ctx.currentTime || !!window.speechSynthesis?.speaking;
  async function waitForSilence() { await sleep(2500); for (let i = 0; i < 70 && talking(); i++) await sleep(250); }

  // --- microphone in ---
  try { await ctx.resume(); await ctx.audioWorklet.addModule('/mic-worklet.js'); }
  catch (e) { return end(t.stopped, e.message, false); } // end() ignores this if the session is already over
  if (over) return; // the server ended the session while audio was starting
  const mic = new AudioWorkletNode(ctx, 'mic');
  let micSrc = ctx.createMediaStreamSource(stream), speaker = store.get('speaker') !== '0';
  // On the speaker, while the coach talks (and 0.4 s after), the mic sends silence so the coach doesn't hear itself.
  mic.port.onmessage = e => { if (ws.readyState === 1 && !guided) ws.send(speaker && ctx.currentTime < playAt + 0.4 ? new ArrayBuffer(e.data.byteLength) : e.data); };
  micSrc.connect(mic); mic.connect(ctx.destination); // the worklet outputs silence; connecting it keeps it running
  const drawSpk = () => { const b = $('#spk'); b.textContent = speaker ? '🔊' : '🎧'; b.setAttribute('aria-pressed', String(speaker)); b.setAttribute('aria-label', speaker ? t.spkOn : t.spkOff); };
  drawSpk();
  $('#spk').onclick = async () => {
    speaker = !speaker; store.set('speaker', speaker ? '1' : '0'); drawSpk();
    stream.getAudioTracks().forEach(tr => { tr.stop(); stream.removeTrack(tr); }); // phones allow one microphone at a time
    try {
      const track = (await navigator.mediaDevices.getUserMedia({ audio: audioIn(speaker) })).getAudioTracks()[0];
      stream.addTrack(track); micSrc.disconnect();
      micSrc = ctx.createMediaStreamSource(new MediaStream([track])); micSrc.connect(mic);
    } catch (e) { caption.textContent = e.message; }
  };

  // --- camera in: one frame a second ---
  const cv = document.createElement('canvas');
  frames = setInterval(() => {
    if (guided || ws.readyState !== 1 || !video.videoWidth || ws.bufferedAmount > 1e6) return;
    cv.width = 768; cv.height = Math.round(768 * video.videoHeight / video.videoWidth);
    cv.getContext('2d').drawImage(video, 0, 0, cv.width, cv.height);
    ws.send(JSON.stringify({ type: 'frame', data: cv.toDataURL('image/jpeg', 0.6).split(',')[1] }));
  }, 1000);
  orbTimer = setInterval(() => { const sp = talking(); orb.className = `orb ${sp ? 'speaking' : ws.readyState === 1 ? 'listening' : ''}`; }, 200);

  navigator.wakeLock?.request('screen').then(w => { wake = w; if (over) w.release(); }).catch(() => {}); // a phone on a stand must not go to sleep

  // Most phones can't open a second camera while the first is still open, so stop the current one first.
  const facingSel = $('#facing');
  facingSel.value = store.get('facing') || 'user';
  facingSel.onchange = async () => {
    const want = facingSel.value, had = store.get('facing') || 'user';
    const open = facing => navigator.mediaDevices.getUserMedia({ video: { ...camera(), facingMode: { exact: facing } } })
      .catch(() => navigator.mediaDevices.getUserMedia({ video: { ...camera(), facingMode: facing } }));
    stream.getVideoTracks().forEach(tr => { tr.stop(); stream.removeTrack(tr); });
    let track;
    try { track = (await open(want)).getVideoTracks()[0]; store.set('facing', want); }
    catch { track = (await open(had).catch(() => null))?.getVideoTracks()[0]; facingSel.value = had; } // no such camera: go back
    if (track) stream.addTrack(track);
    video.srcObject = null; setVideo();
  };
  $('#stop').onclick = () => { finished ? end(t.done, t.doneMsg, true) : end(t.stopped, `${t.step} ${Math.min(cur + 1, n)}/${n}`, false); };

  function stopAll() {
    clearInterval(frames); clearInterval(orbTimer); clearTimeout(showTimer);
    hush(); window.speechSynthesis?.cancel(); ws.onclose = null; ws.close();
    stream.getTracks().forEach(tr => tr.stop());
    ctx.close().catch(() => {}); wake?.release().catch(() => {});
  }
  cleanup = () => { over = true; stopAll(); };
}

// ---------- 3. supervisor ----------
async function supervisor() {
  if (S.level < 2) return codeForm('Supervisor PIN', 'Enter the PIN to see the skill matrix and sign off certifications.', 'Unlock', '#/');
  let d;
  try { d = await api('dashboard'); } catch (e) { app.innerHTML = shell('Supervisor', `<p class="notice bad">${esc(e.message)}</p>`); return; }
  const chip = s => s === 'certified' ? '<span class="chip good">Certified</span>' : s === 'awaiting sign-off' ? '<span class="chip wait">Awaiting sign-off</span>' : s ? '<span class="chip">In training</span>' : '<span class="muted">—</span>';
  const pending = d.runs.filter(r => r.completed && !r.signed_by), certified = d.matrix.reduce((a, w) => a + w.skills.filter(s => s === 'certified').length, 0);
  const maxErr = Math.max(1, ...d.problemSteps.map(s => s.errors)), date = s => s ? new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const count = st => `${st.errors} mistake${st.errors === 1 ? '' : 's'} in ${st.runs} run${st.runs === 1 ? '' : 's'}`;

  const tasks = `<div class="card"><h2>Tasks</h2>${S.procedures.length ? S.procedures.map(p => `<div class="row"><div class="grow">
      <strong class="wrap">${esc(p.title)}</strong>${p.status === 'ready' ? '' : `<span class="small">${statusChip(p)}</span>`}</div>
      <a class="btn sm" href="#/p/${p.id}">Open</a><button type="button" class="btn sm danger" data-delproc="${p.id}">Delete</button></div>`).join('')
      : '<p class="muted">No tasks yet. <a href="#/capture">Film one</a>.</p>'}</div>`;
  const tools = tasks + `<div class="card"><h2>Records and stations</h2><div class="tools">
      <a class="btn" href="/api/export.csv" download>Training records<small>CSV for audits and HR</small></a>
      <a class="btn" href="/api/export.json" download>Robot training data<small>JSON, one demonstration per step</small></a>
      <a class="btn" href="/light.html" target="_blank" rel="noopener">Station light ↗<small>Live status for a station screen</small></a>
    </div></div>`;
  const firstRun = `<div class="card first-run"><h2>No one has been coached yet</h2>
      <p class="muted" style="margin-bottom:14px">This screen fills in as soon as the first trainee finishes a task.</p>
      <ol><li><span>A trainee opens <b>Get coached</b>, picks a task and their language, and points the phone at the work.</span></li>
        <li><span>Ustaad talks them through each step and logs every correction.</span></li>
        <li><span>The finished run lands here. You sign it off and the skill matrix updates.</span></li></ol>
      <a class="btn primary block" href="#/train">Coach someone now</a></div>`;

  app.innerHTML = shell('Supervisor', `${!d.runs.length ? firstRun + tools : `
    <div class="stats"><div class="stat"><b>${d.matrix.length}</b><span>Workers trained</span></div><div class="stat"><b>${certified}</b><span>Certifications</span></div>
      <div class="stat"><b>${pending.length}</b><span>Awaiting sign-off</span></div><div class="stat"><b>${d.runs.length}</b><span>Coached runs</span></div></div>

    ${pending.length ? `<div class="card"><h2>Awaiting your sign-off</h2>
      <div style="margin-bottom:6px"><label for="sup">Signing off as</label><input type="text" id="sup" maxlength="80" placeholder="Your name" value="${esc(store.get('supervisor'))}"></div>
      ${pending.map(r => `<div class="row"><div class="grow"><strong>${esc(r.worker)} · ${esc(r.proc_title ?? 'Deleted procedure')}</strong>
        <span class="muted small">${date(r.ended || r.started)} · ${r.errors} correction${r.errors === 1 ? '' : 's'} · ${esc(S.langs[r.lang] || r.lang)}${r.guided ? ' · guided: steps tapped by the trainee, not checked on camera' : ''}</span></div>
        <button class="btn sm primary" data-sign="${r.id}">Sign off</button></div>`).join('')}</div>` : ''}

    <div class="card"><h2>Skill matrix</h2>${d.matrix.length && d.procedures.length ? `<div class="scroll"><table>
      <tr><th>Worker</th>${d.procedures.map(p => `<th>${esc(p.title)}</th>`).join('')}</tr>
      ${d.matrix.map(w => `<tr><td class="name">${esc(w.worker)}</td>${w.skills.map(s => `<td>${chip(s)}</td>`).join('')}</tr>`).join('')}</table></div>`
      : '<p class="muted">No coached runs yet. The matrix fills in as trainees are coached.</p>'}</div>

    <div class="card"><h2>Steps that cause mistakes</h2>${d.problemSteps.length ? `<p class="muted small" style="margin-bottom:6px">Ustaad can suggest clearer wording for a step
      from the mistakes trainees made on it. You read, edit and approve every change, then see whether mistakes fall.</p>` + d.problemSteps.map((s, i) => `<div class="hbar">
      <div><strong>${esc(s.procedure)} · step ${s.step}</strong><br><span class="muted small">${esc(s.instruction)}</span><br>
        <span class="small">${s.change ? `Reworded ${date(s.change.at)} by ${esc(s.change.by)}. Before: ${count(s.stats.before)} · since: ${count(s.stats.after)}`
          : count(s.stats)}</span></div><b>${s.errors}</b>
      <div class="bar"><i style="width:${Math.round(100 * s.errors / maxErr)}%"></i></div>
      <div class="improve"><button type="button" class="btn sm" data-suggest="${i}">Suggest clearer wording</button></div></div>`).join('') : '<p class="muted">No corrections logged yet.</p>'}</div>

    <div class="card"><h2>Recent runs</h2>${d.runs.length ? `<div class="scroll"><table><tr><th>Worker</th><th>Task</th><th>When</th><th>Steps</th><th>Corrections</th><th>Status</th><th></th></tr>
      ${d.runs.slice(0, 30).map(r => `<tr><td class="name">${esc(r.worker)}</td><td>${esc(r.proc_title ?? 'Deleted')}</td><td>${date(r.started)}</td><td>${r.cur}</td><td>${r.errors}</td>
        <td>${r.signed_by ? `<span class="chip good">Signed: ${esc(r.signed_by)}</span>` : r.completed ? '<span class="chip wait">Completed</span>' : r.ended ? '<span class="chip">Stopped</span>' : '<span class="chip info">In progress</span>'}${r.guided ? ' <span class="chip">Guided</span>' : ''}</td>
        <td><button type="button" class="btn sm danger" data-delrun="${r.id}" aria-label="Delete ${esc(r.worker)}'s run">Delete</button></td></tr>`).join('')}
      </table></div>` : '<p class="muted">Nothing yet.</p>'}</div>
    ${tools}`}

    <div class="card"><h2>Pilot requests from the website</h2>${d.leads.length ? d.leads.map(l => `<div class="row"><div class="grow">
      <strong>${esc(l.company)} · ${esc(l.name)}${l.role ? ` (${esc(l.role)})` : ''}</strong>
      <span class="muted small">${date(l.created)} · <a href="mailto:${esc(l.email)}">${esc(l.email)}</a>${l.phone ? ` · ${esc(l.phone)}` : ''}${l.city ? ` · ${esc(l.city)}` : ''}${l.workers ? ` · ${esc(l.workers)} workers` : ''}${l.industry ? ` · ${esc(l.industry)}` : ''}</span>
      ${l.message ? `<p class="small" style="margin-top:4px">${esc(l.message)}</p>` : ''}</div>
      <button type="button" class="btn sm danger" data-dellead="${l.id}">Delete</button></div>`).join('') : '<p class="muted">None yet. They appear here when someone fills in the form at /pilot.</p>'}</div>

    <div class="card stack" id="models"><h2>Gemini models</h2><p class="muted small">Loading…</p></div>
    <button class="btn" id="lock">Lock supervisor screen</button>`, true);

  app.querySelectorAll('[data-sign]').forEach(b => b.onclick = async () => {
    const name = $('#sup').value.trim();
    if (!name) return $('#sup').focus();
    store.set('supervisor', name); b.disabled = true;
    try { await api(`runs/${b.dataset.sign}/signoff`, { json: { name } }); } catch (e) { alert(e.message); }
    route();
  });
  $('#lock').onclick = async () => { await api('lock', { method: 'POST' }); location.hash = '#/'; };

  // Deleting: every delete asks first, then reloads the screen.
  const remove = (attr, path, ask) => app.querySelectorAll(`[${attr}]`).forEach(b => b.onclick = async () => {
    if (!confirm(ask(b.getAttribute(attr)))) return;
    b.disabled = true;
    try { await api(path(b.getAttribute(attr)), { method: 'DELETE' }); } catch (e) { alert(e.message); }
    route();
  });
  app.querySelectorAll('[data-delproc]').forEach(b => b.onclick = () => deleteProc(b.dataset.delproc));
  remove('data-delrun', id => `runs/${id}`, id => { const r = d.runs.find(x => x.id === id); return `Delete ${r.worker}'s run on "${r.proc_title ?? 'a deleted task'}"? This training record can't be recovered.`; });
  remove('data-dellead', id => `leads/${id}`, id => `Delete the pilot request from ${d.leads.find(l => String(l.id) === id)?.company}?`);

  // Self-improving steps: Gemini suggests wording from the logged mistakes; the supervisor edits and approves it.
  app.querySelectorAll('[data-suggest]').forEach(b => b.onclick = async () => {
    const s = d.problemSteps[b.dataset.suggest], box = b.parentElement;
    b.disabled = true; b.textContent = 'Asking Gemini…';
    let sug;
    try { sug = await api(`procedures/${s.procId}/steps/${s.step}/suggest`, { method: 'POST' }); }
    catch (e) { b.disabled = false; b.textContent = 'Suggest clearer wording'; return alert(e.message); }
    box.innerHTML = `<label for="rw${b.dataset.suggest}">New wording for step ${s.step}</label>
      <textarea id="rw${b.dataset.suggest}" rows="3" maxlength="300">${esc(sug.instruction)}</textarea>
      <p class="muted small">${esc(sug.why)}${sug.mistakes ? ` (from ${sug.mistakes} logged mistake${sug.mistakes === 1 ? '' : 's'})` : ''}</p>
      <div class="ask-btns"><button type="button" class="btn sm primary" data-use>Use this wording</button><button type="button" class="btn sm" data-cancel>Cancel</button></div>`;
    box.querySelector('textarea').focus();
    box.querySelector('[data-cancel]').onclick = () => route();
    box.querySelector('[data-use]').onclick = async e => {
      e.target.disabled = true;
      const by = ($('#sup')?.value || store.get('supervisor') || '').trim() || 'Supervisor';
      try { await api(`procedures/${s.procId}/steps/${s.step}`, { method: 'PUT', json: { instruction: box.querySelector('textarea').value, by } }); route(); }
      catch (err) { e.target.disabled = false; alert(err.message); }
    };
  });

  api('settings').then(s => {
    const box = $('#models'); if (!box) return;
    const opts = (list, curr) => [...new Set([curr, ...list])].filter(Boolean).map(m => `<option ${m === curr ? 'selected' : ''}>${esc(m)}</option>`).join('');
    box.innerHTML = `<h2>Gemini models</h2>${s.error ? `<p class="notice">${esc(s.error)}</p>` : ''}
      <div class="inline"><div><label for="mSop">Writes procedures from video</label><select id="mSop">${opts(s.options.sop, s.modelSop)}</select></div>
      <div><label for="mLive">Live coach</label><select id="mLive">${opts(s.options.live, s.modelLive)}</select></div>
      <button class="btn" id="saveModels">Save</button></div>`;
    $('#saveModels').onclick = async e => { await api('settings', { json: { modelSop: $('#mSop').value, modelLive: $('#mLive').value } }); e.target.textContent = 'Saved'; };
  }).catch(() => {});
}

route();
