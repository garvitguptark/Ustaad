// Ustaad marketing site. Plain JS, no dependencies.
// Loaded as a blocking script in <head> so this first line runs before the body paints (no flash).
// Fail-open: html.js is set only by this file, so if it 404s or fails to parse, nothing is ever hidden
// or collapsed. Scroll reveals go further: they hide an element only in the same step that observes it.
document.documentElement.classList.add('js');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.addEventListener('DOMContentLoaded', () => {
  for (const f of [menu, reveals, pauses, demo, pilotForm]) {
    try { f(); } catch (e) { console.error(e); }
  }
});

// ---------- mobile menu: disclosure button, Esc closes, focus moves in and back ----------
function menu() {
  const btn = document.querySelector('.menu-btn'), nav = document.getElementById('site-nav');
  if (!btn || !nav) return;
  const isOpen = () => btn.getAttribute('aria-expanded') === 'true';
  const set = open => { btn.setAttribute('aria-expanded', String(open)); nav.classList.toggle('open', open); };
  btn.addEventListener('click', () => { set(!isOpen()); if (isOpen()) nav.querySelector('a').focus(); });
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
    if (el.getBoundingClientRect().top < innerHeight) continue; // already on screen: leave it alone
    el.classList.add('pre');
    el.querySelectorAll('[data-count]').forEach(n => { n.textContent = '0'; });
    io.observe(el);
  }
}
function countUp(n) {
  const to = Number(n.dataset.count), t0 = performance.now(), dur = 1300;
  const dp = (n.dataset.count.split('.')[1] || '').length; // "58.9" keeps one decimal; 15000 prints as 15,000
  const fmt = { minimumFractionDigits: dp, maximumFractionDigits: dp };
  const tick = t => {
    const p = Math.min(1, (t - t0) / dur);
    n.textContent = (to * (1 - (1 - p) ** 3)).toLocaleString('en-IN', fmt);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---------- pause buttons (WCAG 2.2.2: anything moving for more than 5 s can be paused) ----------
function pauses() {
  for (const b of document.querySelectorAll('[data-pause]')) {
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      document.querySelector(b.dataset.pause)?.classList.toggle('user-paused', on);
    });
  }
}

// ---------- hero: looping coach demo ----------
// Each beat: [event, what the coach says]. 'ok' confirms the current step, 'bad' is a correction.
const DEMO = [
  { lang: 'hi', step: 'चरण', done: 'शाबाश!', doneMsg: 'सभी चरण पूरे हुए। सुपरवाइज़र पुष्टि करेंगे।',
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
    ] },
  { lang: 'ta', step: 'படி', done: 'அருமை!', doneMsg: 'எல்லா படிகளும் முடிந்தன. மேற்பார்வையாளர் உறுதி செய்வார்.',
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
    ] },
  { lang: 'en', step: 'Step', done: 'Well done!', doneMsg: 'All steps complete. Your supervisor will sign off.',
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
    ] },
];

function demo() {
  const fig = document.getElementById('demo');
  // Reduced motion, or no IntersectionObserver: the static frame written in the HTML stays as it is.
  if (!fig || reduce || !('IntersectionObserver' in window)) return;
  const scr = fig.querySelector('.screen'), q = s => scr.querySelector(s);
  const segs = scr.querySelectorAll('.segs i'), cap = q('.c-caption'), orb = q('.orb'), card = q('.c-card');
  const over = q('.c-over'), errsEl = q('.c-errs'), countEl = q('.c-count'), chips = fig.querySelectorAll('.demo-langs i');
  const n = 5;

  let onScreen = true;
  const live = () => onScreen && !document.hidden && !fig.classList.contains('user-paused');
  const sync = () => fig.classList.toggle('off', !live());
  new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; sync(); }).observe(fig);
  document.addEventListener('visibilitychange', sync);
  // ponytail: a 50 ms poll makes every wait pause-aware (off-screen, hidden tab, Pause button); fine for one loop per page.
  const wait = ms => new Promise(done => {
    const tick = () => { if (live()) ms -= 50; if (ms > 0) setTimeout(tick, 50); else done(); };
    setTimeout(tick, 50);
  });

  const drawStep = (L, i) => {
    const [text, warn] = L.steps[i];
    card.innerHTML = `<div class="ph">${i + 1}</div><div><span class="lbl">${L.step} ${i + 1}/${n}</span><p class="c-h">${text}</p>${warn ? `<p class="warn">⚠ ${warn}</p>` : ''}</div>`;
    card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap');
  };
  const progress = (cur, errs) => {
    segs.forEach((s, k) => { s.className = k < cur ? 'done' : k === cur ? 'cur' : ''; });
    countEl.textContent = `${Math.min(cur + 1, n)}/${n}`;
    errsEl.hidden = !errs;
    errsEl.textContent = `✗ ${errs}`;
    scr.dataset.step = String(cur);
  };
  const flash = kind => { scr.classList.add(`flash-${kind}`); setTimeout(() => scr.classList.remove(`flash-${kind}`), 900); };
  const speak = async text => {
    orb.className = 'orb speaking';
    const words = text.split(' ');
    for (let k = 1; k <= words.length; k++) { cap.textContent = words.slice(0, k).join(' '); await wait(170); }
    orb.className = 'orb listening';
  };

  (async () => {
    await wait(1200); // let the phone's entrance finish on the static frame first
    for (let k = 0; ; k = (k + 1) % DEMO.length) {
      const L = DEMO[k];
      scr.lang = L.lang;
      chips.forEach((c, j) => c.classList.toggle('on', j === k));
      let cur = 0, errs = 0;
      cap.textContent = '';
      drawStep(L, 0); progress(0, 0);
      over.classList.remove('show');
      await wait(500);
      for (const [ev, say] of L.beats) {
        if (ev === 'bad') { errs++; flash('bad'); }
        if (ev === 'ok') { flash('good'); cur++; if (cur < n) drawStep(L, cur); }
        progress(cur, errs);
        await speak(say);
        await wait(1500);
      }
      q('.c-over-h').textContent = L.done;
      q('.c-over-p').textContent = L.doneMsg;
      over.classList.add('show');
      await wait(3600);
    }
  })();
}

// ---------- request a pilot ----------
function pilotForm() {
  const form = document.getElementById('pilot-form');
  if (!form) return;
  const msg = document.getElementById('form-msg'), btn = form.querySelector('button[type=submit]'), label = btn.textContent;
  form.addEventListener('invalid', () => { msg.textContent = 'Please fill in the highlighted fields.'; }, true);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    // Keys are exactly the input names: name, email, phone, company, role, city, workers, industry, message, website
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
    } catch (err) {
      msg.textContent = err instanceof TypeError ? 'We couldn’t reach the server. Check your connection and try again.' : err.message;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}
