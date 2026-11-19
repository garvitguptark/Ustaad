---
name: ustaad-rules
description: "Safety, data and code rules for the Ustaad factory-coaching app. Use whenever you edit Ustaad code: the live coach prompt or its tools (coach.js), procedure writing or translation (gemini.js), the database, search or records (db.js), the server and its API (server.js), the phone app (public/), the website (site/), or when deploying or committing."
---

# Ustaad rules

Ustaad coaches new factory workers through real tasks with real hazards, and its training records are audit
evidence for ISO 9001 and IATF 16949. These rules protect the worker, the records and the plant. Follow them
in every change, and say so when a request would break one instead of quietly working around it.

## 1. Worker safety comes first

- The AI never certifies anyone. Only a supervisor signs off a completed run (`POST runs/:id/signoff`).
  Never add a path where the model, a tool call or a timer marks a run as signed off.
- The coach checks the procedure's safety gear before step 1 and gives each step's safety warning before
  that step starts. Never remove or shorten `safety_gear` or `safety_warning`, in prompts, schemas or the UI.
- When the coach cannot see clearly it must ask to be shown (`flag_error` with kind `cannot_see`). Never
  let it guess that a step was done.
- Steps are confirmed one at a time, in order. `applyToolCall` in `coach.js` is the only gate: it rejects
  skipped, repeated or out-of-range step numbers. Any change to step tracking must keep `npm test` passing.

## 2. Training records are evidence

- Never delete or rewrite rows in `runs` or `events`. Deleting a procedure keeps its runs.
- Use parameterized SQL only (`db.prepare('... WHERE id = ?').run(id)`). Never build SQL from strings.
- Never run `DROP TABLE` or `DELETE` without a `WHERE` clause.
- CSV export neutralises cells that start with `= + - @` so a worker's name can never run as a formula.

## 3. Secrets stay on the server

- `GEMINI_API_KEY` lives only in `.env` (local) or the Cloud Run environment / Secret Manager. Never put a
  key in `public/`, `site/`, a commit, a log line or a URL.
- Before any public deployment, `ACCESS_CODE` and `SUPERVISOR_PIN` must be set. Refuse to deploy a public
  URL without them: anyone with the link could spend the plant's Gemini credits and sign off workers.
- `.env` and `data/` are git-ignored. Check `git status` before every commit.

## 4. Gemini

- Always create the client with `httpOptions: { apiVersion: 'v1beta' }` (see `ai()` in `gemini.js`); the
  SDK's default version has no Live endpoint and returns 404.
- Models get overloaded (429/503), hang (504) or are closed to new projects (404). Never assume one model
  is available: procedure writing tries the person's chosen models in order and asks before switching.
- Procedures are written in plain English first; worker-facing translations come from `translateProcedure`
  and must keep the same number and order of steps.

## 5. Language and the screen

- Six languages: Hindi, Tamil, Marathi, Telugu, Bengali, English. When you add a worker-facing label, add it
  to every language in `T` / `TS` in `public/app.js`. Simple shop-floor words, one instruction at a time.
- Tap targets at least 44 px, visible focus outlines, text contrast at least 4.5:1, and respect
  `prefers-reduced-motion`.

## 6. The website

- No fabricated social proof: no testimonials, customer logos, "trusted by" lines or invented results.
  Only sourced figures (TeamLease, ASI 2023-24) and honest statements about pilots.

## 7. Before you commit

1. Run `npm test`; it must print `ok`.
2. Run `node --check` on every changed `.js` file.
3. Commit as the repository owner only. Do not add AI co-author lines or "generated with" footers.
