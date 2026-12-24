CREATE TABLE innings_summaries (
  match_id   TEXT NOT NULL REFERENCES matches(id),
  innings    INT  NOT NULL,
  summary    TEXT NOT NULL,
  highlights JSONB NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('ai', 'template')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, innings)   -- one summary per innings, even if two code paths race
);
