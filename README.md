# Ustaad

Live AI coach for factory workers, in their own language, on an ordinary phone.

1. **Capture**: a senior operator films a task once, or you paste a public YouTube link. Gemini writes the procedure, with a key frame for every step of an uploaded video. You tick which Gemini models to try, best first, and Ustaad asks before switching when one is busy.
2. **Search**: find any task by name, tool or step, with typo tolerance and in any language a procedure has been translated into.
3. **Coach**: a phone on a stand watches the trainee and talks them through each step in Hindi, Tamil, Marathi, Telugu, Bengali or English. It catches skipped steps, wrong order, mistakes and missing safety gear. A second model checks the camera picture before any step counts.
   A reply that isn't coaching (another script such as Chinese, or chat-style markdown, which Live models occasionally
   produce) is cut off before the trainee hears the rest, and the model is reminded of its language. `COACH_DEBUG=1`
   logs what the coach heard and said, turn by turn.
   If Gemini Live can't be reached, the coach switches to **guided mode**: the phone reads each step aloud and the trainee taps *Step done* or *Mistake*. Those runs are marked "Guided" for the supervisor and in the CSV, because no camera check confirmed them. Set `COACH_OFFLINE=1` to always use it.
4. **Certify**: every run is logged step by step. A supervisor signs off, sees the skill matrix and the steps that cause mistakes, and exports training records as CSV.

Live at https://ustaad-ud4h5kwvzq-el.a.run.app (website) and https://ustaad-ud4h5kwvzq-el.a.run.app/app (the app).

## A/B test with Flagsmith (Toggle Wars, Track 01)

The home page runs a real A/B test on the website's main buttons, served and measured with
[Flagsmith Experimentation](https://docs.flagsmith.com/experimentation).

**The question.** A plant manager landing on the home page sees two buttons. Do more of them take a first step if we
ask for a pilot first, or if we let them try the coach first?

| | Main (orange) button | Second button |
| --- | --- | --- |
| **control** | Request a pilot | Open live app → |
| **try_first** | Try the live coach | Request a pilot → |

**Hypothesis.** Leading with "Try the live coach" instead of "Request a pilot" gets more home page visitors to click a
main hero button, because trying it costs them nothing.

**How it is set up in Flagsmith**

| Piece | Value |
| --- | --- |
| Feature flag | `hero_cta`, multivariate: control value `control`, one variation `try_first` (key `try_first`) |
| Experiment | "Hero button: try first vs pilot first", 100% of visitors, split 50/50 |
| Primary metric | **Hero button click**: event `hero_click`, Occurrence, higher is better |
| Also tracked | **Pilot request**: event `pilot_request`, Occurrence (too rare to decide a four-day test, kept for later) |
| Warehouse | Flagsmith's managed warehouse (Environment Settings → Warehouse) |

**How the code uses it.** All of it is in [`site/assets/experiment.js`](site/assets/experiment.js), about 40 lines,
loaded as a module on every website page:

1. Loads the Flagsmith JS SDK (`@flagsmith/flagsmith@12.4.0`) and starts it with `enableEvents: true`.
2. Gives each browser an anonymous, random visitor ID kept in `localStorage`, and identifies with it. Flagsmith buckets
   on that ID, so a visitor sees the same version on every visit, and exposures and clicks join up per visitor.
3. Calls `getExperimentFlag('hero_cta')`, which returns the visitor's version and records the exposure. For
   `try_first` it swaps the two buttons' order, text and style.
4. On a click on either hero button, sends `trackEvent('hero_click')` and waits for `flushEvents()` (at most 0.8 s)
   before following the link, so the event isn't lost when the page changes.
5. When the "Request a pilot" form is sent, [`site/assets/site.js`](site/assets/site.js) fires a `pilot-sent` browser
   event, and `experiment.js` sends `trackEvent('pilot_request')`.

It fails open: with no key, a blocked CDN, or Flagsmith unreachable, the page stays exactly as written (the control).
No personal data goes to Flagsmith, only the random visitor ID and the two event names.

**What we found (as of 28 Nov 2026)**

The experiment started on 24 Nov. Flagsmith shows 16 visitors enrolled. Two of them were our own checks: the go-live
check on 24 Nov (landed in `try_first`, no click) and a labelled test click on 25 Nov (`test-visit-2026-11-25`, landed in
control). Leaving those out:

| Version | Real visitors | Clicked a hero button | Click rate |
|---|---|---|---|
| control ("Request a pilot" first) | 5 | 4 | 80% |
| try_first ("Try the live coach" first) | 9 | 5 | 56% |

Pilot first is ahead so far, which goes against our hypothesis, but 14 visitors is far too few to call a winner, and
Flagsmith agrees: it has not computed a chance to be best yet. The test keeps running. When it ends, the winner rolls
out by changing `hero_cta`'s value, with no redeploy. Next we want to test the coach itself: which way of explaining a
step gets trainees through with fewer mistakes.

**Run it with your own Flagsmith project**

1. Sign up at [flagsmith.com](https://flagsmith.com) and open your project's environment.
2. **Environment Settings → Warehouse**: choose **Flagsmith** and click **Enable**.
3. **Features → Create Feature**: name `hero_cta`, enabled, value `control`. Add a variant with value and label `try_first`, weight 0.
4. **Metrics → Create Metric** twice: `hero_click` and `pilot_request`, both Occurrence, higher is better.
5. **SDK Keys**: copy the client-side environment key into `ENV_KEY` at the top of `site/assets/experiment.js`. It is
   public by design. An empty key turns the test off.
6. Deploy the site, then **Experiments → Create Experiment**: flag `hero_cta`, 100% rollout, split evenly, primary metric
   "Hero button click", expected direction Increase. It starts immediately and locks the flag while it runs.
7. To see your own version, open the home page; to land in the other one, clear `ustaad-visitor` from the site's local
   storage and reload. Results appear on the experiment's page in Flagsmith (the first events can take a while to
   process).

## On the shop floor

- **Station QR cards.** Every procedure page shows a QR card to print and stick on the workstation. Scanning it (with the
  app's **Scan QR** button or any phone camera) opens that task, ready to coach, so nobody types on a greasy screen.
  Set `PUBLIC_URL` to the address phones use (for example the Cloud Run URL); otherwise the card uses whatever address
  the page was opened on, and warns when that is `localhost`.
- **Andon station light.** Open `/light.html?proc=<task id>` (the card's **Station light** button) on a tablet or wall
  screen at the station; it needs the access code once. It turns amber while a step is in progress, green when a step
  is confirmed, red with the reason when the coach logs a mistake, and back to ready when a run stops. Without
  `?proc=` it shows every station. Set `ADVISORY_HOLD_WEBHOOK` to send the same "hold" as JSON to a station light or
  the line's PLC gateway. This is an **advisory** signal: Ustaad is not a certified safety device (ISO 13849), so the
  plant's own safety system decides whether to stop anything.
- **Procedures that improve themselves.** The Supervisor screen lists the steps that cause the most mistakes. For any
  of them, Gemini suggests clearer wording from the mistakes the coach logged; the supervisor edits and approves it.
  The procedure gets a new version with the change on record, translations are redone in the background, and the
  screen shows mistakes per run before and after the change.
- **Robot demonstration data.** Supervisors can export every completed run as step-labelled demonstrations
  (`/api/export.json`): the task, the procedure version and each step's instruction as coached, tools, safety warning,
  how long it took, the camera picture that confirmed it, the mistakes made and corrected, and the sign-off. Workers
  appear only as a keyed pseudonym. This is step-level data (what was done, when and what it looked like), not arm
  trajectories.
- **YouTube search.** With `YOUTUBE_API_KEY` set, the "Film a task" screen searches YouTube (official Data API) and the
  person picks one video to build a procedure from.

## Run it

You need **Node.js 22.13 or newer** (it has the built-in SQLite this app uses) and **Git**.

1. Get the code and install the two dependencies:

```bash
git clone <your repo URL> ustaad
cd ustaad
npm install
```

2. Copy `.env.example` to `.env` and paste a Gemini API key after `GEMINI_API_KEY=` (get one at https://aistudio.google.com/apikey). `.env` is never committed.
3. Check it and start the server:

```bash
npm test
npm start
```

4. Open http://localhost:8000 in Chrome for the website, or http://localhost:8000/app for the app. The camera and microphone work on `localhost` without HTTPS.

The website (`site/`) has Home, How it works, Pricing and a Request a pilot form. Pilot requests are saved and listed on the app's Supervisor screen.

Procedures and training records live in `data/`, which is not in git. A fresh copy starts empty, so film or upload a task first.

## Use it on a phone

The camera only works over HTTPS, so give the phone an HTTPS link to this PC with a tunnel, for example:

```bash
npx cloudflared tunnel --url http://localhost:8000
```

Before you share a link, set `ACCESS_CODE` and `SUPERVISOR_PIN` in `.env`. Without them anyone with the link can use your Gemini key and sign off certifications.

On Android Chrome, open the menu and choose **Add to Home screen** to install it like an app.

## Phone app

Today Ustaad is an installable web app: on Android Chrome, **Add to Home screen** gives it its own icon, full screen,
with shortcuts to *Get coached* and *Supervisor*. The Play Store version will wrap this same app as a Trusted Web
Activity with [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) (`npx @bubblewrap/cli init --manifest
https://YOUR-DOMAIN/manifest.webmanifest`), so there is no second codebase. That needs a stable HTTPS domain and a
`/.well-known/assetlinks.json` with the app's signing-key fingerprint, added once the signing key exists.

## Live on Google Cloud

Ustaad runs on Cloud Run in Mumbai (`asia-south1`), project `ustaad-515215`, at
https://ustaad-ud4h5kwvzq-el.a.run.app. Its data lives in a **Neon** PostgreSQL database in Singapore
(`ap-southeast-1`). The app connects straight to it with `DATABASE_URL` (Neon's pooled connection string) and
`DATABASE_SSL=verify`, so no proxy or extra container is needed. Any PostgreSQL works the same way. For data residency
in production, move to a database hosted in India.

Cloud Run scales to zero when nobody is using it (max one instance, session affinity for the live coach), so the first
visit after a quiet spell takes a few seconds. The Cloud Run service account needs `Cloud Run Builder` for source builds.

To release a new version:

```bash
gcloud builds submit --region asia-south1 --pack image=asia-south1-docker.pkg.dev/ustaad-515215/cloud-run-source-deploy/ustaad:TAG .
gcloud run services replace ustaad-service.yaml --region asia-south1
```

`ustaad-service.yaml` describes the container (image `ustaad:TAG`, zero to one instance, session affinity, a 3600 s
timeout) and the app's environment: `GEMINI_API_KEY`, `ACCESS_CODE`, `SUPERVISOR_PIN`, `DATABASE_URL`,
`DATABASE_SSL=verify`, `PUBLIC_URL` and `YOUTUBE_API_KEY`. It holds secrets, so it is kept outside the repository and
never committed.

To change only the app's settings: `gcloud run services update ustaad --region asia-south1 --update-env-vars KEY=VALUE`.

## Copy local data into PostgreSQL

The copy tool moves procedures, step pictures, translations and records from the local SQLite file into the database
named by `DATABASE_URL`. Running it again adds nothing:

```bash
DATABASE_URL='postgresql://USER:PASSWORD@HOST/DB' DATABASE_SSL=verify npm run copy-to-postgres
```

The app creates its tables on first start. `npm test` runs against PostgreSQL too when `DATABASE_URL` points at an
empty, throwaway database.

## How it is built

| File | Job |
| --- | --- |
| `server.js` | Web server, API, access codes, static files |
| `gemini.js` | Writes a procedure from a video, translates it, lists models |
| `coach.js` | Bridges the phone to a Gemini Live session and logs every step and correction |
| `db.js` | Storage: PostgreSQL (Neon) when `DATABASE_URL` is set, else SQLite in `data/`; search, skill matrix, CSV export |
| `public/` | The phone app (plain HTML, CSS and JavaScript, no build step) |
| `site/` | The website; `site/assets/experiment.js` is the Flagsmith A/B test |
| `test.js` | Self-check for step tracking, search and storage: `npm test` |
| `copy-to-postgres.js` | One-time copy of local data into PostgreSQL |
| `.agents/skills/ustaad-rules/` | Agent Skill: safety, records and secrets rules for coding agents |

The Gemini key never leaves the server. Model names can be changed on the Supervisor screen.

## Not built yet

- Step pictures for YouTube links. Gemini watches the video on YouTube, so no key frames are saved.
- Nano Banana step cards and separate TTS voice-overs. The cards use frames from the expert's video and the coach speaks live.
- BigQuery analytics, and vector (meaning-based) search.
- Per-person logins. There is one access code per plant and one supervisor PIN.
