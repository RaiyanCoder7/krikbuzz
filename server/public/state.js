// Pure client-side match state. No DOM here, so it is unit-tested in Node (server/test/webstate.test.js).
// The server is the source of truth: this only applies the same rules to the same balls.
export const MAX_FEED = 100;

export function createState() {
  return {
    lastSeq: 0, // highest ball seq seen: sent as ?since= when reconnecting
    scoreSeq: 0, // score includes every ball up to this seq
    seen: new Set(), // seqs already in the feed (a replayed ball must not be shown twice)
    feed: [], // newest first
    innings: 1,
    predictInnings: 1,
    nextOpenOver: 0, // 0-based over fans can still predict, or null when none is open
    oversPerInnings: 5,
    score: { runs: 0, wickets: 0, legalBalls: 0 },
    inningsComplete: false,
  };
}

export const overs = (legalBalls) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const runRate = (runs, legalBalls) => (legalBalls === 0 ? 0 : Math.round(((runs * 6) / legalBalls) * 100) / 100);

/** Start from the server's snapshot (one consistent read: score and lastSeq belong together). */
export function applyServerState(st, s) {
  st.innings = s.innings;
  st.predictInnings = s.innings;
  st.oversPerInnings = s.oversPerInnings ?? st.oversPerInnings;
  st.score = { runs: s.score.runs, wickets: s.score.wickets, legalBalls: s.score.legalBalls };
  st.scoreSeq = s.lastSeq;
  st.lastSeq = Math.max(st.lastSeq, s.lastSeq);
  st.nextOpenOver = s.nextOpenOver;
  st.inningsComplete = false;
}

function insertDesc(feed, ball) {
  let i = 0;
  while (i < feed.length && feed[i].seq > ball.seq) i++;
  feed.splice(i, 0, ball);
}

/**
 * Apply one ball (from history, live, or a reconnect replay). Safe to call twice with the same ball.
 * Feed and score have separate guards: a ball can be new to the feed but already inside the
 * server snapshot's score (history), and it must not be counted twice.
 * Returns events worth announcing to screen readers.
 */
export function applyBall(st, ball) {
  const events = [];
  if (!st.seen.has(ball.seq)) {
    st.seen.add(ball.seq);
    insertDesc(st.feed, ball);
    if (st.feed.length > MAX_FEED) st.seen.delete(st.feed.pop().seq);
  }
  if (ball.seq > st.lastSeq) st.lastSeq = ball.seq;
  if (ball.seq <= st.scoreSeq) return events;
  st.scoreSeq = ball.seq;

  if (ball.innings !== st.innings) {
    st.innings = ball.innings;
    st.score = { runs: 0, wickets: 0, legalBalls: 0 };
    st.inningsComplete = false;
  }
  st.predictInnings = st.innings;
  st.score.runs += ball.runsBat + ball.extras;
  if (ball.wicket) st.score.wickets += 1;
  if (ball.isLegal) st.score.legalBalls += 1;
  st.nextOpenOver = ball.over + 1 < st.oversPerInnings ? ball.over + 1 : null;

  if (ball.wicket) events.push({ type: 'wicket', text: `Wicket! ${ball.dismissed ?? ball.batter} is out. ${st.score.runs} for ${st.score.wickets}.` });
  if (st.score.legalBalls >= st.oversPerInnings * 6 || st.score.wickets >= 10) {
    st.inningsComplete = true;
    st.predictInnings = st.innings + 1; // predictions for the next innings open straight away
    st.nextOpenOver = 0;
    events.push({ type: 'innings_end', text: `Innings ${st.innings} ends on ${st.score.runs} for ${st.score.wickets}.` });
  } else if (ball.isLegal && st.score.legalBalls % 6 === 0) {
    events.push({ type: 'over', text: `End of over ${ball.over + 1}. ${st.score.runs} for ${st.score.wickets}.` });
  }
  return events;
}

/** Attach a commentary line to a ball already in the feed. Returns false if the ball is not there. */
export function applyCommentary(st, msg) {
  const ball = st.feed.find((b) => b.seq === msg.seq);
  if (!ball) return false;
  ball.commentary = msg.text;
  ball.commentarySource = msg.source;
  return true;
}

export function ballLabel(b) {
  if (b.wicket) return { short: 'W', long: 'Wicket', kind: 'wicket' };
  if (b.extraType === 'wide') return { short: b.extras > 1 ? `${b.extras}Wd` : 'Wd', long: 'Wide', kind: 'extra' };
  if (b.extraType === 'noball') return { short: b.runsBat ? `Nb+${b.runsBat}` : 'Nb', long: b.runsBat ? `No ball, ${b.runsBat} off the bat` : 'No ball', kind: 'extra' };
  if (b.extraType === 'bye') return { short: `${b.extras}B`, long: `${b.extras} bye${b.extras === 1 ? '' : 's'}`, kind: 'extra' };
  if (b.extraType === 'legbye') return { short: `${b.extras}Lb`, long: `${b.extras} leg bye${b.extras === 1 ? '' : 's'}`, kind: 'extra' };
  if (b.runsBat === 0) return { short: '•', long: 'Dot ball', kind: 'dot' };
  if (b.runsBat === 4) return { short: '4', long: 'Four', kind: 'four' };
  if (b.runsBat === 6) return { short: '6', long: 'Six', kind: 'six' };
  return { short: String(b.runsBat), long: `${b.runsBat} run${b.runsBat === 1 ? '' : 's'}`, kind: 'run' };
}
