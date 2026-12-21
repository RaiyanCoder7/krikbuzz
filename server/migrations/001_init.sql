CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- last_seq is the per-match sequence counter. Bumping it inside the same
-- transaction as the ball insert (see balls.ts) makes seq gapless and ordered.
CREATE TABLE matches (
  id             TEXT PRIMARY KEY,
  team_a         TEXT NOT NULL,
  team_b         TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'live',
  current_innings INT NOT NULL DEFAULT 1,
  last_seq       INT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE balls (
  id           BIGSERIAL PRIMARY KEY,
  match_id     TEXT NOT NULL REFERENCES matches(id),
  seq          INT  NOT NULL,
  innings      INT  NOT NULL CHECK (innings > 0),
  over         INT  NOT NULL CHECK (over >= 0),
  ball_in_over INT  NOT NULL CHECK (ball_in_over >= 0),
  batter       TEXT NOT NULL,
  bowler       TEXT NOT NULL,
  runs_bat     INT  NOT NULL DEFAULT 0 CHECK (runs_bat >= 0),
  extras       INT  NOT NULL DEFAULT 0 CHECK (extras >= 0),
  extra_type   TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  is_legal     BOOLEAN NOT NULL,
  wicket       BOOLEAN NOT NULL DEFAULT false,
  wicket_kind  TEXT,
  dismissed    TEXT,
  commentary   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, seq)
);

INSERT INTO matches (id, team_a, team_b) VALUES ('demo', 'India', 'Australia');
