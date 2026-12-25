<!--
Paste these sections into ARCHITECTURE.md.
Keep the "Reconnect and replay" section YOU wrote. It is not in this file on purpose.
Check every statement against your code before you submit: you will be asked about each one.
-->

## Components and data flow

```
Browser (plain JS)  --REST + Bearer JWT-->  Express API  --SQL-->  Postgres (Neon)
        \--WebSocket /ws?matchId&since-->   Hub  <--- Simulator (lease holder) ---^
                                              |  AI workers run beside the feed:
                                              |  commentary, moderation, Ask routing, summaries
```

One Node process serves the API, the WebSocket hub, the simulator and the static UI. Postgres is the source of truth. Sockets are an optimisation on top of it.

## Invariants the design relies on

1. **seq is gapless and ordered.** `appendBall` is a single SQL statement: it bumps `matches.last_seq` and inserts the ball together. The row lock serialises writers, and a failed insert rolls the counter back.
2. **Write first, broadcast second.** A ball is broadcast only after it is stored, so anything a client misses can be read back from the database.
3. **The feed never waits for anything else.** Scoring, commentary and summaries run after the broadcast. An LLM outage cannot delay a ball.
4. **Predictions lock on a database fact.** An over is locked once a ball with that over exists. The prediction transaction takes `SELECT ... FOR SHARE` on the match row, and `appendBall` updates that row, so a prediction cannot be inserted after the first ball of the over was stored. `UNIQUE (user, match, innings, over)` prevents double predictions.
5. **Scoring is idempotent.** Only predictions with `scored_at IS NULL` are touched, so it is safe to run after every over and again on boot.
6. **One simulator per match.** A lease on the match row (renewed every ball, 10 s expiry, released on graceful shutdown) means two instances cannot scramble over and innings numbering.
7. **Migrations are serialised** by a transaction-level advisory lock, so parallel processes cannot apply one twice.
8. **Roles come from the database on every request.** The JWT carries only the user id. Signup always creates a fan, and admin exists only through environment variables.

## How the AI is kept honest

- **Numbers come from SQL or from the ball row, never from a model.**
- **Ask the match:** a rule router maps the question to one of 9 fixed intents (an LLM may only choose from that same list when the rules do not match). SQL computes the facts and a fixed template writes the answer. Predictions, career statistics, unknown players and anything outside the stored match are refused.
- **Commentary and summaries:** the model sees only that ball's facts (or one innings' facts). Its text is rejected if it contains a number that is not in the facts, names a player that is not in the facts, or claims a milestone, a six on a single, a wicket on a dot ball, and so on. A rejected or missing line is replaced by a template built from the same data, so every ball still gets a line. The WebSocket message says `source: "ai"` or `"template"`.
- **Moderation:** a local filter (spelling and spacing tricks included) first, then an LLM classifier with a 1.5 s timeout. If the LLM is unavailable the message is allowed, because obvious abuse was already caught locally and chat should not go down when a free API does.
- **Budget:** one rate-limited client. Moderation and Ask may use the whole requests-per-minute budget, per-ball commentary only 70% of it. A 429 or 5xx pauses calls. Every failure ends in a template or local rule.

## What breaks first at 100,000 fans

1. **One process holding all the sockets.** Memory per connection, file descriptors and the CPU cost of 100,000 sends per ball. Fix: many hub instances behind a load balancer and Redis pub/sub, one channel per match. The lease holder publishes each ball once and every instance forwards it to its own sockets. Each ball is already serialised once and the same string is sent to everyone. Slow sockets are dropped when their buffer grows and they catch up by replay.
2. **A reconnect storm** after a deploy or a network event: 100,000 clients ask for `since=N` at once and every one runs a database query. Fix: serve replay from an in-memory ring buffer of recent balls on each instance, fall back to the database only for older gaps, and keep jittered client backoff (the UI already has it).
3. **Read traffic on page load** (`state`, `balls`, leaderboard, chat history). Fix: cache them for about a second behind a CDN or in memory.
4. **Prediction bursts at every over boundary.** Every prediction share-locks the match row, and `appendBall` has to wait for the lock, so a burst can delay the next ball. Fix: stop taking that lock for the check. Use an in-memory or Redis "current over" counter, and close predictions one ball before the over starts.
5. **Chat and Ask limits are per instance** (in memory). Fix: move them to Redis. Moderation calls grow with chat volume, so queue them, keep the local filter in front and consider slow mode.
6. **LLM cost** stays flat for commentary (one call per ball, whatever the audience) but grows with chat and Ask traffic.

## Trade-offs and known gaps

- Two-instance fan-out (Redis) is not built. The lease and the replay design make it a contained change.
- Per-ball commentary depends on the provider quota, so a share of lines are templates.
- The demo match keeps only its latest balls. A client further behind than the window gets everything that still exists.
- Chat messages are not replayed after a reconnect. A client reads recent history with `GET /chat`.
- No push notifications, offline mode or voice.