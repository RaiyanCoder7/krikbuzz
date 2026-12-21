# Architecture

## Overview
One Node process serves the REST API and the WebSocket hub and owns the ball simulator.
Postgres is the source of truth; sockets are an optimisation on top of it.

```
React client --REST/JWT--> Express API ----> Postgres
      \--WebSocket /ws--> Hub <-- Simulator --^   (write, then broadcast)
```

## Data model
`users`, `matches` (with `last_seq`), `balls` (UNIQUE `(match_id, seq)`). Later: `predictions`
(UNIQUE `(user_id, match_id, innings, over)`), `chat_messages`, `overs`.

## Key decisions
- **seq is allocated in the same transaction as the insert** by bumping `matches.last_seq`.
  The row lock serialises writers, so seq is gapless and strictly increasing.
- **Write first, broadcast second.** The DB is always ahead of the sockets, so anything a client
  missed can be recovered from it.
- **One serialised path for generating balls.** The timer and `POST /simulate` share a promise
  chain, so two balls are never produced from the same state.
- **Simulator state is rebuilt from the balls table on boot**, so restarts continue the same innings
  and seq never resets. Innings numbers keep increasing for the demo match, so (innings, over) is unique.
- **Scoring is one pure function** (`computeScore`) used by the API, the UI and the AI facts.
- Roles: signup always creates a `fan`; admin comes only from env vars. The role is read from the DB
  on every request, not from the token.
- `over` and `ballInOver` are 0-based. Wides and no-balls are not legal balls and share the slot of the
  legal ball that replaces them.

## Reconnect and replay
_(write this in your own words after implementing `replayThenGoLive`: what the client sends,
what the server does, how you avoid a gap, a duplicate or a reordering.)_

## What breaks first at 100,000 fans
_(fill in after Day 3; see the plan.)_
