# AI usage notes

I used Claude (Anthropic) throughout this build, as a pair programmer. This file says where it helped, where its output was wrong, what I checked myself, and where I did not use it.

## Used AI for

- **Planning:** the architecture, the data model, the day-by-day plan, and why the API and WebSocket must run on a long-running host (Render) and not on serverless.
- **Code, which I then ran, tested and deployed:** auth and roles, the scoring function, the ball simulator, the WebSocket hub, predictions and the leaderboard, chat with a rate limiter, the moderation filter, the LLM client, AI commentary, "Ask the match", innings summaries, the web UI, data retention, the simulator lease, and the migration lock.
- **Tests:** unit and integration tests, and the 50-client load and reconnect script.
- **Reading failures:** I pasted test output and server logs and asked what they meant.
- **Docs:** first drafts of the README and the architecture sections.
- **The reconnect replay (`replayThenGoLive`):** I tried to write it myself and got stuck on the race between the history query and live balls. Claude then gave me the function and the reasoning (join the room first, buffer live balls, send missed balls in order, drain the buffer and go live with no `await` in between). I typed it in, ran its tests (including the one that sends balls while the replay is running), and I can explain each step.

## AI got it wrong / I caught it by

- **Migration runner raced.** The AI-written "check, then apply" runner failed when parallel test files ran it at once (`duplicate key ... pg_type_typname_nsp_index`). Found by running the test suite. Fixed with a transaction-level advisory lock.
- **Load-test script measured wrongly.** It counted replayed balls as slow fan-out (spread max 4805 ms with zero gaps). The numbers contradicted each other, which led to the cause. Fixed by counting live and replayed balls separately.
- **Each ball cost four database round trips**, so latency was high from my laptop. Fixed with a single-statement insert that also allocates `seq`.
- **Tests were too slow for a remote database.** Hub tests timed out against Neon, so I reduced their sizes (I also missed one of the edits at first and the test waited for a ball that never existed).
- **The LLM call failed on Render (400, "unexpected model name format").** The model name went straight into a URL. Found in the Render logs. The code now cleans and validates the config, and the app had fallen back to templates meanwhile.
- **A chat rate-limit test failed because the test called the real Gemini API,** which made each message slow enough that the 10-second window moved. Found from my test output. Tests no longer call an LLM, and chat moderation now has a 1.5 s timeout.
- **Running the server locally and on Render against one database started two simulators** that scrambled over and innings numbers. My local logs also showed connection errors. Fixed with a database lease (one simulator per match) and a pool error handler, which the AI-written code lacked (an unhandled pool error would crash the process).
- **Found by the AI's own tests before I received the code, and confirmed when I re-ran the suite:** commentary cleanup left a `Commentary:` prefix on quoted lines, "How many sixes have been hit?" was refused because "been" looked like a player name, and a UI re-render would have taken keyboard focus away from the prediction buttons.
- **Flagged by the AI, not by me:** the endless demo match would have filled the free database before 31 Jan. I accepted the fix (keep only the latest balls) and ran its test.

## What I checked myself

- Ran the full test suite against my real Neon database (all passing, including the replay race test).
- Ran the 50-client load test against the live Render URL: no gaps or duplicates, fan-out spread p50 26 ms, p95 43 ms, max 142 ms, and replay to 5 reconnecting clients.
- Clicked through the live app: scoreboard, feed, predictions, chat, Ask and login.
- Read the code I deploy well enough to explain it. I did not accept anything I could not explain.

## Where I did not use AI

- **Accounts, secrets and deployment:** I created the Neon database and the Render service and entered the API key, JWT secret and passwords in the dashboards myself. No secret was pasted into a chat.
- **Running and judging the results:** I ran the tests, the load tests and the live checks on my own machine and decided what counted as done.
- **Product design for AI:** the model never writes a number. SQL and the ball data supply every figure, and a model's text is rejected if it contains a number or player that is not in the facts. Templates cover every failure.

## Things I would do differently

- Use a separate database branch for local work from the first day.
- Write the replay logic before asking for help, and ask for a review instead of the code.