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

const shell = (title, body, wide = false) => `<div class="stripe"></div><div class="page ${wide ? 'wide' : ''}">
  <div class="top"><a class="back" href="#/" aria-label="Back to home">←</a><h1>${esc(title)}</h1></div><div class="stack">${body}</div></div>`;
const statusChip = p => p.status === 'ready' ? '<span class="chip good">Ready</span>' : p.status === 'failed' ? '<span class="chip bad">Failed</span>' : '<span class="chip wait">Processing</span>';
const keyNotice = () => S.hasKey ? '' : `<div class="notice">The server has no Gemini API key yet, so filming and coaching will not work. Add <b>GEMINI_API_KEY</b> to the <b>.env</b> file and restart the server.</div>`;

// ---------- router ----------
async function route() {
  cleanup?.(); cleanup = null;
  try { S = await api('state'); } catch (e) { app.innerHTML = `<div class="page"><p class="boot">Cannot reach the Ustaad server. ${esc(e.message)}</p></div>`; return; }
  if (!S.level) return codeForm('Enter the access code', 'Ask your supervisor for the code for this plant.', 'Open');
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  ({ capture, p: procedure, train, supervisor }[name] || home)(arg);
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
    <nav class="roles">
      <a class="role" href="#/capture"><span class="num">01</span><div><h2>Film a task</h2><p>Senior operator: show it once, explain it aloud.</p></div><span class="go">→</span></a>
      <a class="role main" href="#/train"><span class="num">02</span><div><h2>Get coached</h2><p>Trainee: be talked through it, step by step. ${ready ? `${ready} task${ready > 1 ? 's' : ''} ready.` : ''}</p></div><span class="go">→</span></a>
      <a class="role" href="#/supervisor"><span class="num">03</span><div><h2>Supervisor</h2><p>See who is certified, sign off, export records.</p></div><span class="go">→</span></a>
    </nav></div></div>`;
}

// ---------- 1. capture ----------
function capture() {
  let alive = true; cleanup = () => { alive = false; };
  app.innerHTML = shell('Film a task', `${keyNotice()}
    <form class="card stack" id="f">
      <div><label for="title">Task name</label><input type="text" id="title" maxlength="120" placeholder="e.g. Crimping the 6-pin connector"></div>
      <label class="drop"><input type="file" id="video" accept="video/*" capture="environment">
        <strong id="picked">Record or choose a video</strong><span class="muted small">Do the task at normal speed and say what you are doing, in any language. Keep it under 5 minutes.</span></label>
      <div><label for="yt">Or paste a YouTube link</label><input type="text" id="yt" inputmode="url" autocomplete="off" placeholder="https://www.youtube.com/watch?v=…">
        <p class="muted small" style="margin-top:6px">The video must be public. Gemini watches it on YouTube, so step pictures are not added.</p></div>
      <button class="btn primary block">Build the procedure</button>
    </form>
    <div class="card stack" id="work" hidden><h2 id="stage">Uploading</h2><div class="bar"><i></i></div><p class="muted small">Keep this screen open. This usually takes a minute or two.</p></div>
    <p class="notice bad" id="err" hidden></p>
    <div class="card"><h2>Procedures</h2>${S.procedures.length ? S.procedures.map(p => `
      <a class="row" href="#/p/${p.id}"><div class="grow"><strong>${esc(p.title)}</strong><span class="muted small">${esc(p.status === 'ready' ? new Date(p.created).toLocaleDateString() : p.stage)}</span></div>${statusChip(p)}</a>`).join('')
      : '<p class="muted">None yet. Film the first one above.</p>'}</div>`);

  $('#video').onchange = e => { const f = e.target.files[0]; if (f) { $('#picked').textContent = `${f.name} (${(f.size / 1e6).toFixed(0)} MB)`; $('#yt').value = ''; } };
  $('#yt').oninput = () => { if ($('#yt').value.trim() && $('#video').files[0]) { $('#video').value = ''; $('#picked').textContent = 'Record or choose a video'; } };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const file = $('#video').files[0], link = $('#yt').value.trim(), stage = t => { $('#stage').textContent = t; }, bar = f => { $('#work .bar i').style.width = `${Math.round(f * 100)}%`; };
    if (!file && !link) { $('#err').hidden = false; $('#err').textContent = 'Choose a video or paste a YouTube link.'; return; }
    $('#f').hidden = true; $('#work').hidden = false; $('#err').hidden = true;
    try {
      const path = `procedures?title=${encodeURIComponent($('#title').value)}`;
      const { id } = link ? (stage('Sending the link to Gemini'), await api(path, { json: { youtube: link } }))
        : await upload(path, file, f => { bar(f * 0.5); stage(`Uploading ${Math.round(f * 100)}%`); });
      bar(0.55);
      let p;
      while (alive) {
        p = await api(`procedures/${id}`);
        if (p.status !== 'processing') break;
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
    app.innerHTML = shell(p.title, `<div class="card stack">${statusChip(p)}<p>${esc(p.stage)}</p></div>
      ${S.level >= 2 ? '<button class="btn danger" id="del">Delete</button>' : ''}`);
    if (p.status === 'processing') { const t = setTimeout(route, 3000); cleanup = () => clearTimeout(t); }
  } else {
    app.innerHTML = shell(p.title, `
      <div class="card stack"><div><label>Safety gear</label><div class="chips">${p.safety_gear.length ? p.safety_gear.map(g => `<span class="chip info">${esc(g)}</span>`).join('') : '<span class="muted">None listed</span>'}</div></div>
        ${p.source ? `<p class="small muted">Written from <a href="${esc(p.source)}" target="_blank" rel="noopener noreferrer">this YouTube video ↗</a></p>` : ''}
        <a class="btn primary block" href="#/train/${p.id}">Coach someone on this</a></div>
      <div class="card"><h2>${p.steps.length} steps</h2><ol class="steps">${p.steps.map((s, i) => `<li>
        ${p.frames[i] ? `<img class="shot" src="/frames/${p.id}/${i + 1}.jpg" alt="Step ${i + 1} key frame" loading="lazy">` : '<div class="shot none"></div>'}
        <div><h3>${esc(s.instruction)}</h3>
          ${s.tools?.length ? `<p class="meta">Tools: ${esc(s.tools.join(', '))}</p>` : ''}
          ${s.quality_check ? `<p class="meta">Check: ${esc(s.quality_check)}</p>` : ''}
          ${s.safety_warning ? `<p class="warn">⚠ ${esc(s.safety_warning)}</p>` : ''}</div></li>`).join('')}</ol></div>
      ${S.level >= 2 ? '<button class="btn danger" id="del">Delete this procedure</button>' : ''}`);
  }
  const del = $('#del');
  if (del) del.onclick = async () => { if (confirm(`Delete "${p.title}"? Past training records are kept.`)) { await api(`procedures/${id}`, { method: 'DELETE' }); location.hash = '#/capture'; } };
}

// ---------- 2. train ----------
function train(preselect) {
  const ready = S.procedures.filter(p => p.status === 'ready');
  let lang = store.get('lang') || 'hi';
  const draw = () => {
    const t = T[lang], name = $('#name')?.value ?? store.get('worker'), sel = $('#proc')?.value ?? preselect;
    app.innerHTML = shell(t.start, `${keyNotice()}${ready.length ? `
      <form class="card stack" id="f">
        <div><label>${t.lang}</label><div class="langs">${Object.keys(NATIVE).map(l => `<button type="button" data-l="${l}" aria-pressed="${l === lang}">${NATIVE[l]}</button>`).join('')}</div></div>
        <div><label for="proc">${t.task}</label><select id="proc">${ready.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select></div>
        <div><label for="name">${t.name}</label><input type="text" id="name" list="workers" maxlength="80" required autocomplete="off" value="${esc(name)}">
          <datalist id="workers">${S.workers.map(w => `<option value="${esc(w)}">`).join('')}</datalist></div>
        <p class="notice bad" id="err" hidden></p>
        <button class="btn primary block" id="go">${t.start}</button>
      </form>` : `<div class="card stack"><p>No task has been filmed yet.</p><a class="btn primary block" href="#/capture">Film a task</a></div>`}`);
    app.querySelectorAll('.langs button').forEach(b => b.onclick = () => { lang = b.dataset.l; store.set('lang', lang); draw(); });
    if ($('#f')) $('#f').onsubmit = async e => {
      e.preventDefault();
      const go = $('#go'), worker = $('#name').value.trim(), procId = $('#proc').value;
      // Audio must be unlocked inside the tap, before any waiting.
      const ctx = new AudioContext();
      go.disabled = true; go.textContent = t.preparing; store.set('worker', worker);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: camera(), audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        try {
          const [proc, run] = await Promise.all([api(`procedures/${procId}?lang=${lang}`), api('runs', { json: { procId, worker, lang } })]);
          await coach({ ctx, stream, proc, runId: run.id, lang });
        } catch (err) { stream.getTracks().forEach(tr => tr.stop()); throw err; }
      } catch (err) {
        ctx.close().catch(() => {});
        go.disabled = false; go.textContent = t.start;
        $('#err').hidden = false;
        $('#err').textContent = err.name === 'NotAllowedError' ? 'Ustaad needs the camera and microphone. Allow them in the browser and try again.'
          : err.name === 'NotFoundError' || !navigator.mediaDevices ? 'No camera or microphone found. On a phone, open the app over https.' : err.message;
      }
    };
  };
  draw();
}

const camera = () => ({ facingMode: store.get('facing') || 'user', width: { ideal: 1280 } });

async function coach({ ctx, stream, proc, runId, lang }) {
  const t = T[lang], n = proc.steps.length, text = i => proc.local?.steps[i] || proc.steps[i];
  let cur = 0, errors = 0, shown = 0, playAt = 0, captionDone = true, finished = false, over = false, showTimer, wake, frames, orbTimer;
  const sources = new Set();

  app.innerHTML = `<div class="coach">
    <video autoplay playsinline muted></video>
    <div class="c-top"><div class="segs">${proc.steps.map(() => '<i></i>').join('')}</div><span class="c-count"></span><span class="c-errs" hidden></span>
      <button class="c-btn" id="flip" aria-label="Switch camera">⟲</button><button class="c-btn" id="stop" aria-label="Stop training">✕</button></div>
    <div class="c-bottom"><div class="c-voice"><span class="orb"></span><p class="c-caption">${t.connecting}</p></div>
      <div class="c-card"></div></div></div>`;
  const root = $('.coach'), video = $('video'), caption = $('.c-caption'), orb = $('.orb');
  const setVideo = () => { video.srcObject = stream; video.classList.toggle('mirror', stream.getVideoTracks()[0]?.getSettings().facingMode !== 'environment'); };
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
    if (m.type === 'caption') { caption.textContent = ((captionDone ? '' : caption.textContent) + m.text).slice(-220); captionDone = false; }
    if (m.type === 'turn') captionDone = true;
    if (m.type === 'interrupted') { hush(); captionDone = true; }
    if (m.type === 'status') caption.textContent = t.connecting;
    if (m.type === 'step' || m.type === 'complete') { cur = m.cur; flash('good'); drawProgress(); clearTimeout(showTimer); if (cur < n) drawStep(cur); }
    if (m.type === 'error') { errors++; flash('bad'); drawProgress(); navigator.vibrate?.(200); }
    if (m.type === 'card') { drawStep(m.step - 1); clearTimeout(showTimer); showTimer = setTimeout(() => shown !== cur && cur < n && drawStep(cur), 10000); }
    if (m.type === 'complete') { finished = true; waitForSilence().then(() => end(t.done, t.doneMsg, true)); }
    if (m.type === 'fatal') end(t.stopped, m.text, false);
  };
  ws.onclose = () => { if (!finished) end(t.stopped, `${t.step} ${Math.min(cur + 1, n)}/${n}`, false); };
  // Let the coach finish its goodbye before the done screen covers it, but never wait more than 20 s.
  async function waitForSilence() { await sleep(2500); for (let i = 0; i < 70 && playAt > ctx.currentTime; i++) await sleep(250); }

  // --- microphone in ---
  try { await ctx.resume(); await ctx.audioWorklet.addModule('/mic-worklet.js'); }
  catch (e) { return end(t.stopped, e.message, false); } // end() ignores this if the session is already over
  if (over) return; // the server ended the session while audio was starting
  const mic = new AudioWorkletNode(ctx, 'mic'), micSrc = ctx.createMediaStreamSource(stream);
  mic.port.onmessage = e => { if (ws.readyState === 1) ws.send(e.data); };
  micSrc.connect(mic); mic.connect(ctx.destination); // the worklet outputs silence; connecting it keeps it running

  // --- camera in: one frame a second ---
  const cv = document.createElement('canvas');
  frames = setInterval(() => {
    if (ws.readyState !== 1 || !video.videoWidth || ws.bufferedAmount > 1e6) return;
    cv.width = 768; cv.height = Math.round(768 * video.videoHeight / video.videoWidth);
    cv.getContext('2d').drawImage(video, 0, 0, cv.width, cv.height);
    ws.send(JSON.stringify({ type: 'frame', data: cv.toDataURL('image/jpeg', 0.6).split(',')[1] }));
  }, 1000);
  orbTimer = setInterval(() => { const sp = playAt > ctx.currentTime; orb.className = `orb ${sp ? 'speaking' : ws.readyState === 1 ? 'listening' : ''}`; }, 200);

  navigator.wakeLock?.request('screen').then(w => { wake = w; if (over) w.release(); }).catch(() => {}); // a phone on a stand must not go to sleep

  $('#flip').onclick = async () => {
    const facing = (store.get('facing') || 'user') === 'user' ? 'environment' : 'user';
    try {
      const next = (await navigator.mediaDevices.getUserMedia({ video: { ...camera(), facingMode: { exact: facing } } })).getVideoTracks()[0];
      stream.getVideoTracks().forEach(tr => { tr.stop(); stream.removeTrack(tr); });
      stream.addTrack(next); store.set('facing', facing); setVideo();
    } catch {} // only one camera: nothing to switch to
  };
  $('#stop').onclick = () => { finished ? end(t.done, t.doneMsg, true) : end(t.stopped, `${t.step} ${Math.min(cur + 1, n)}/${n}`, false); };

  function stopAll() {
    clearInterval(frames); clearInterval(orbTimer); clearTimeout(showTimer);
    hush(); ws.onclose = null; ws.close();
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

  app.innerHTML = shell('Supervisor', `
    <div class="stats"><div class="stat"><b>${d.matrix.length}</b><span>Workers trained</span></div><div class="stat"><b>${certified}</b><span>Certifications</span></div>
      <div class="stat"><b>${pending.length}</b><span>Awaiting sign-off</span></div><div class="stat"><b>${d.runs.length}</b><span>Coached runs</span></div></div>

    ${pending.length ? `<div class="card"><h2>Awaiting your sign-off</h2>
      <div style="margin-bottom:6px"><label for="sup">Signing off as</label><input type="text" id="sup" maxlength="80" placeholder="Your name" value="${esc(store.get('supervisor'))}"></div>
      ${pending.map(r => `<div class="row"><div class="grow"><strong>${esc(r.worker)} · ${esc(r.proc_title ?? 'Deleted procedure')}</strong>
        <span class="muted small">${date(r.ended || r.started)} · ${r.errors} correction${r.errors === 1 ? '' : 's'} · ${esc(S.langs[r.lang] || r.lang)}</span></div>
        <button class="btn sm primary" data-sign="${r.id}">Sign off</button></div>`).join('')}</div>` : ''}

    <div class="card"><h2>Skill matrix</h2>${d.matrix.length && d.procedures.length ? `<div class="scroll"><table>
      <tr><th>Worker</th>${d.procedures.map(p => `<th>${esc(p.title)}</th>`).join('')}</tr>
      ${d.matrix.map(w => `<tr><td class="name">${esc(w.worker)}</td>${w.skills.map(s => `<td>${chip(s)}</td>`).join('')}</tr>`).join('')}</table></div>`
      : '<p class="muted">No coached runs yet. The matrix fills in as trainees are coached.</p>'}</div>

    <div class="card"><h2>Steps that cause mistakes</h2>${d.problemSteps.length ? d.problemSteps.map(s => `<div class="hbar">
      <div><strong>${esc(s.procedure)} · step ${s.step}</strong><br><span class="muted small">${esc(s.instruction)}</span></div><b>${s.errors}</b>
      <div class="bar"><i style="width:${Math.round(100 * s.errors / maxErr)}%"></i></div></div>`).join('') : '<p class="muted">No corrections logged yet.</p>'}</div>

    <div class="card"><h2>Recent runs</h2>${d.runs.length ? `<div class="scroll"><table><tr><th>Worker</th><th>Task</th><th>When</th><th>Steps</th><th>Corrections</th><th>Status</th></tr>
      ${d.runs.slice(0, 30).map(r => `<tr><td class="name">${esc(r.worker)}</td><td>${esc(r.proc_title ?? 'Deleted')}</td><td>${date(r.started)}</td><td>${r.cur}</td><td>${r.errors}</td>
        <td>${r.signed_by ? `<span class="chip good">Signed: ${esc(r.signed_by)}</span>` : r.completed ? '<span class="chip wait">Completed</span>' : r.ended ? '<span class="chip">Stopped</span>' : '<span class="chip info">In progress</span>'}</td></tr>`).join('')}
      </table></div>` : '<p class="muted">Nothing yet.</p>'}
      <p style="margin-top:14px"><a class="btn" href="/api/export.csv" download>Export training records (CSV)</a></p></div>

    <div class="card"><h2>Pilot requests from the website</h2>${d.leads.length ? d.leads.map(l => `<div class="row"><div class="grow">
      <strong>${esc(l.company)} · ${esc(l.name)}${l.role ? ` (${esc(l.role)})` : ''}</strong>
      <span class="muted small">${date(l.created)} · <a href="mailto:${esc(l.email)}">${esc(l.email)}</a>${l.phone ? ` · ${esc(l.phone)}` : ''}${l.city ? ` · ${esc(l.city)}` : ''}${l.workers ? ` · ${esc(l.workers)} workers` : ''}${l.industry ? ` · ${esc(l.industry)}` : ''}</span>
      ${l.message ? `<p class="small" style="margin-top:4px">${esc(l.message)}</p>` : ''}</div></div>`).join('') : '<p class="muted">None yet. They appear here when someone fills in the form at /pilot.</p>'}</div>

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
