CREATE TABLE predictions (
  id         BIGSERIAL PRIMARY KEY,
  user_id    INT  NOT NULL REFERENCES users(id),
  match_id   TEXT NOT NULL REFERENCES matches(id),
  innings    INT  NOT NULL CHECK (innings > 0),
  "over"     INT  NOT NULL CHECK ("over" >= 0),
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points     INT,
  scored_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- one prediction per fan per over, enforced by the database, not just by code
  UNIQUE (user_id, match_id, innings, "over")
);
CREATE INDEX predictions_unscored_idx ON predictions (match_id) WHERE scored_at IS NULL;
CREATE INDEX balls_over_idx ON balls (match_id, innings, "over");

CREATE TABLE chat_messages (
  id         BIGSERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    INT  NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_idx ON chat_messages (match_id, id DESC);
