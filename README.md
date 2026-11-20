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
https://ustaad-762434999940.asia-south1.run.app. Its data lives in **AlloyDB Express** (PostgreSQL 18) in Singapore
(`asia-southeast1`, cluster `ustaad-db`, instance `ustaad-primary`), because Express is not offered in India. For data
residency in production, move to standard AlloyDB in `asia-south1`.

Each Cloud Run instance runs two containers:

| Container | Job |
| --- | --- |
| `app` | Ustaad itself, on port 8080. Starts only after `proxy` reports ready. |
| `proxy` | Google's AlloyDB Auth Proxy (`gcr.io/alloydb-connectors/alloydb-auth-proxy`). Opens `127.0.0.1:5432` to AlloyDB with short-lived certificates tied to the Cloud Run service account, so the app connects with `DATABASE_SSL=off`. |

The Cloud Run service account needs the roles `AlloyDB Client` and `Service Usage Consumer`, and `Cloud Run Builder` for source builds.

To release a new version:

```bash
gcloud builds submit --region asia-south1 --pack image=asia-south1-docker.pkg.dev/ustaad-515215/cloud-run-source-deploy/ustaad:TAG .
gcloud run services replace ustaad-service.yaml --region asia-south1
```

`ustaad-service.yaml` describes both containers (image `ustaad:TAG`, the proxy and its `/startup` probe on port 9090,
min and max one instance, session affinity, a 3600 s timeout) and the app's environment: `GEMINI_API_KEY`,
`ACCESS_CODE`, `SUPERVISOR_PIN`, `DATABASE_URL=postgres://postgres:PASSWORD@127.0.0.1:5432/postgres` and
`DATABASE_SSL=off`. It holds secrets, so it is kept outside the repository and never committed.

To change only the app's settings: `gcloud run services update ustaad --region asia-south1 --container app --update-env-vars KEY=VALUE`.

## Copy data into AlloyDB

From a computer, run the Auth Proxy locally (signed in with `gcloud auth print-access-token`, or application default
credentials) and point the copy tool at it. It copies procedures, step pictures, translations and records once, and
running it again adds nothing:

```bash
docker run -d -p 127.0.0.1:55433:5432 gcr.io/alloydb-connectors/alloydb-auth-proxy:latest --address 0.0.0.0 --public-ip --token "$(gcloud auth print-access-token)" projects/ustaad-515215/locations/asia-southeast1/clusters/ustaad-db/instances/ustaad-primary
DATABASE_URL=postgres://postgres:PASSWORD@127.0.0.1:55433/postgres DATABASE_SSL=off npm run copy-to-postgres
```

The app creates its tables on first start. `npm test` runs against PostgreSQL too when `DATABASE_URL` points at an
empty, throwaway database.

## How it is built

| File | Job |
| --- | --- |
| `server.js` | Web server, API, access codes, static files |
| `gemini.js` | Writes a procedure from a video, translates it, lists models |
| `coach.js` | Bridges the phone to a Gemini Live session and logs every step and correction |
| `db.js` | Storage: PostgreSQL/AlloyDB when `DATABASE_URL` is set, else SQLite in `data/`; search, skill matrix, CSV export |
| `public/` | The phone app (plain HTML, CSS and JavaScript, no build step) |
| `test.js` | Self-check for step tracking, search and storage: `npm test` |
| `copy-to-postgres.js` | One-time copy of local data into PostgreSQL/AlloyDB |
| `.agents/skills/ustaad-rules/` | Agent Skill: safety, records and secrets rules for coding agents |

The Gemini key never leaves the server. Model names can be changed on the Supervisor screen.

## Not built yet

- Step pictures for YouTube links. Gemini watches the video on YouTube, so no key frames are saved.
- Nano Banana step cards and separate TTS voice-overs. The cards use frames from the expert's video and the coach speaks live.
- BigQuery analytics, and vector (meaning-based) search in AlloyDB.
- Per-person logins. There is one access code per plant and one supervisor PIN.
