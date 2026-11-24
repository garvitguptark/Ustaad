// A/B test on the home page hero, run with Flagsmith Experimentation.
// Flag "hero_cta": control keeps "Request a pilot" first; variant "try_first" leads with "Try the live coach".
// Metric events: "hero_click" (either hero button clicked), "pilot_request" (pilot form sent).
// Fail-open: no key, a blocked CDN or a Flagsmith outage leaves the page exactly as written (the control).
const ENV_KEY = '53vo7CG5gDgAQReGoceKNZ'; // Flagsmith client-side environment key (public by design). Empty = experiment off.
const FLAG = 'hero_cta';

if (ENV_KEY) run().catch(e => console.warn('experiment off:', e));

async function run() {
  const { default: flagsmith } = await import('https://cdn.jsdelivr.net/npm/@flagsmith/flagsmith@12.4.0/+esm');
  await flagsmith.init({ environmentID: ENV_KEY, enableEvents: true, identity: visitorId() });
  const send = async (name) => { flagsmith.trackEvent(name); await Promise.race([flagsmith.flushEvents(), new Promise(r => setTimeout(r, 800))]); };

  const row = document.querySelector('.hero-copy .cta-row');
  if (row) {
    const variant = flagsmith.getExperimentFlag(FLAG)?.value; // also records this visitor's exposure
    if (variant === 'try_first') {
      const [pilot, app] = row.querySelectorAll('a.btn');
      app.className = 'btn primary';
      app.textContent = 'Try the live coach';
      pilot.className = 'btn line';
      pilot.innerHTML = 'Request a pilot <span class="arr" aria-hidden="true">→</span>';
      row.prepend(app);
    }
    row.addEventListener('click', async e => {
      const a = e.target.closest('a.btn');
      if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return; // new-tab clicks: no wait needed
      e.preventDefault();
      await send('hero_click'); // flush before leaving the page, or the batched event is lost
      location.href = a.href;
    });
  }
  addEventListener('pilot-sent', () => send('pilot_request'));
}

// Anonymous, sticky per browser, so a visitor sees the same version every time.
function visitorId() {
  try {
    let id = localStorage.getItem('ustaad-visitor');
    if (!id) localStorage.setItem('ustaad-visitor', id = crypto.randomUUID());
    return id;
  } catch { return crypto.randomUUID(); }
}
