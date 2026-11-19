# Ustaad

Live AI coach for factory workers, in their own language, on an ordinary phone.

1. **Capture**: a senior operator films a task once, or you paste a public YouTube link. Gemini writes the procedure, with a key frame for every step of an uploaded video. You tick which Gemini models to try, best first, and Ustaad asks before switching when one is busy.
4. **Search**: find any task by name, tool or step, with typo tolerance and in any language a procedure has been translated into.
2. **Coach**: a phone on a stand watches the trainee and talks them through each step in Hindi, Tamil, Marathi, Telugu, Bengali or English. It catches skipped steps, wrong order, mistakes and missing safety gear.
3. **Certify**: every run is logged step by step. A supervisor signs off, sees the skill matrix and the steps that cause mistakes, and exports training records as CSV.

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

## Live on Google Cloud

Ustaad runs on Cloud Run in Mumbai (`asia-south1`), project `ustaad-515215`:

```bash
gcloud run deploy ustaad --source . --region asia-south1 --allow-unauthenticated --env-vars-file cloudrun-env.yaml --timeout 3600 --min-instances 1 --max-instances 1 --session-affinity --memory 1Gi
```

`cloudrun-env.yaml` holds `GEMINI_API_KEY`, `ACCESS_CODE`, `SUPERVISOR_PIN` and either `DATABASE_URL` or `DATA_DIR: /tmp/ustaad-data`. It is made from `.env` and never committed.

## Keep the data in AlloyDB

Without `DATABASE_URL`, Cloud Run keeps data in its temporary disk, which is wiped on every redeploy. To keep it in AlloyDB:

1. In Cloud Console, open **AlloyDB** and use the **AlloyDB Express** card to create a cluster in `asia-south1` (PostgreSQL 18). Note its host and the `postgres` password.
2. Copy the procedures, step pictures and records from this computer into it, once:

```bash
DATABASE_URL=postgres://postgres:PASSWORD@HOST:5432/postgres npm run copy-to-postgres
```

3. Put the same `DATABASE_URL` in `cloudrun-env.yaml` instead of `DATA_DIR`, and redeploy.

The app creates its tables on first start. `npm test` runs against PostgreSQL too when `DATABASE_URL` points at an empty, throwaway database.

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
