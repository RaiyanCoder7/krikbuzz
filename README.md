# Krikbuzz Live

A live cricket match centre. Every ball of an always-live demo match is stored, numbered and pushed to every connected fan over WebSockets. Fans can predict the next over, chat, ask questions about the match, and read AI commentary.

- **Live app:** https://krikbuzz.onrender.com/ (API, WebSocket and web UI on one URL)
- **Architecture and design decisions:** [ARCHITECTURE.md](ARCHITECTURE.md)
- **Where AI helped and where I checked it:** [AI-NOTES.md](AI-NOTES.md)

## What it does

| Area | What you get |
|---|---|
| Live feed | Ball-by-ball feed and scoreboard (runs, wickets, overs counted on legal balls only, run rate) |
| Realtime | WebSocket fan-out. A reconnecting client sends its last `seq` and receives every missed ball, in order, before live ones |
| Predictions | Predict the runs bucket (0-5, 6-10, 11+) of an over before it starts. One per fan per over. 10 points for the right bucket, 3 for a neighbouring bucket. Live leaderboard |
| Chat | Realtime chat per match, 5 messages per 10 s per user, abuse blocked with HTTP 422 |
| AI | One commentary line per ball, "Ask the match" answers from stored data, LLM chat moderation, an innings summary with 3 highlights |
| Roles | `fan` and `admin`, enforced on the server |

## Tech

Node 20, TypeScript, Express, `ws`, PostgreSQL (Neon), plain JavaScript web UI (no build step) served by the same server. LLM: Gemini (any OpenAI-compatible provider also works).

## Run it locally

```bash
cd server
cp .env.example .env     # then fill in the values below
npm install
npm run migrate          # also runs automatically on start
npm run dev              # http://localhost:4000
```

**Use your own database for local work** (for example a separate Neon branch). The server also generates the demo match, and a second simulator on the production database would fight the first (a lease prevents scrambled data, but your local UI would not receive production balls).

### Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `DATABASE_SSL` | Postgres connection (`DATABASE_SSL=true` for Neon) |
| `JWT_SECRET` | at least 32 random characters |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | creates or promotes the admin account on start |
| `BALL_INTERVAL_MS` (2500), `OVERS_PER_INNINGS` (5) | demo match pace and innings length |
| `RETENTION_BALLS` (10000) | latest balls of the demo match to keep |
| `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_RPM`, `LLM_BASE_URL` | AI. Without a key the app still runs with templates and local rules |

## Tests

```bash
cd server
npm test                       # unit tests, no database needed
DATABASE_URL=... npm test      # adds the database and WebSocket tests (use a throwaway database)
```

Windows Command Prompt: `set DATABASE_URL=...` then `npm test`. Tests never call a real LLM.

Load and reconnect test (50 clients on one match, 5 of them drop and reconnect):

```bash
cd loadtest && npm install
WS_URL=wss://YOUR-APP.onrender.com node 50-clients.js
```

Result on the live deployment: no gaps or duplicates, fan-out spread p50 26 ms, p95 43 ms, max 142 ms, and all 5 reconnecting clients were replayed their missed balls.

## API

All paths are under `/api`. Auth is `Authorization: Bearer <token>`.

| Method and path | Notes |
|---|---|
| `GET /health` | `{ "status": "ok" }` |
| `POST /auth/signup`, `POST /auth/login` | `{ token, user }` |
| `GET /matches` | list with `lastSeq` |
| `GET /matches/:id/state` | scoreboard for the current innings and the next open over |
| `GET /matches/:id/balls?since=<seq>` | `{ balls: [...] }`, every ball after `seq` |
| `POST /matches/:id/predictions` | `{ innings, over, bucket }`. 409 `over_locked` or `already_predicted` |
| `GET /matches/:id/predictions/mine`, `GET /matches/:id/leaderboard` | |
| `GET /matches/:id/chat`, `POST /matches/:id/chat` | `{ text }`. 429 rate limited, 422 blocked |
| `POST /matches/:id/ask` | `{ question }` returns `{ answer }`. Open to anonymous fans, rate limited |
| `GET /matches/:id/summaries`, `GET /matches/:id/innings/:n/summary` | AI innings summary |
| `POST /matches/:id/simulate` | admin only. `{ balls: 1..12 }` forces extra deliveries |

**WebSocket:** `/ws?matchId=<id>&since=<seq>`. Messages are JSON with a `type`: `ball` (with an increasing integer `seq`), `caught_up`, `commentary`, `leaderboard`, `chat`, `innings_summary`.

## Conventions worth knowing

- `over` and `ballInOver` are 0-based in the API and database. The UI shows overs 1-based.
- `innings` keeps increasing for the demo match (1, 2, 3...), so `(innings, over)` is unique and `seq` never resets.
- The demo match keeps only its latest balls (`RETENTION_BALLS`) so the free database cannot fill up.