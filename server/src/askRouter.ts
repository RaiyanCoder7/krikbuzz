/**
 * Turns a fan's question into one of a fixed set of intents. Pure and deterministic: no database,
 * no LLM. Whatever a question says, the only things that can come out are (a) one of these intents,
 * (b) a refusal, or (c) "unknown" (the caller may ask an LLM to pick from the SAME intent list).
 * Numbers in an answer never come from here or from the LLM: they come from SQL (see ask.ts).
 */
export type Intent =
  | 'top_scorer' | 'top_wicket_taker' | 'score' | 'run_rate' | 'wickets'
  | 'last_over' | 'boundaries' | 'extras' | 'player_stats';

export const INTENTS: Intent[] = [
  'top_scorer', 'top_wicket_taker', 'score', 'run_rate', 'wickets', 'last_over', 'boundaries', 'extras', 'player_stats',
];

export interface Route {
  intent: Intent;
  player?: string;
  scope: 'match' | 'innings';
}

export type Routed =
  | { kind: 'route'; route: Route }
  | { kind: 'refuse'; reason: string }
  | { kind: 'unknown' };

export const SUPPORTED_HELP =
  'the top scorer, the top wicket-taker, the current score, run rate, wickets, the last over, boundaries, extras, or a named player\'s runs and wickets';

const FUTURE = /\b(will|would|going to|gonna|predict\w*|forecast|likely|chances?|odds|probabilit\w*|should)\b/;
const OUTSIDE =
  /\b(career|lifetime|all[- ]time|history|historic\w*|world cup|ipl|tests?|odi|t20i?|rankings?|salary|age|born|birth\w*|height|weather|injur\w*|why|average|strike rate|economy|century|fifty|hundred|records?)\b/;

const STOP_NAMES = new Set([
  'the', 'a', 'an', 'any', 'anyone', 'anybody', 'someone', 'everyone', 'team', 'teams', 'batter', 'batsman',
  'bowler', 'he', 'she', 'they', 'it', 'there', 'india', 'australia', 'opener', 'side', 'innings', 'match', 'over', 'we', 'you',
  'been', 'just', 'also', 'ever', 'already', 'all', 'both', 'many', 'much', 'more', 'being', 'then', 'now',
]);
const KNOWN_CAPS = new Set([
  'India', 'Indian', 'Australia', 'Australian', 'Krikbuzz', 'Who', 'What', 'Whats', 'Which', 'How', 'Is', 'Are', 'Was',
  'Were', 'Did', 'Does', 'Do', 'Has', 'Have', 'Can', 'Could', 'Tell', 'Show', 'Give', 'The', 'This', 'That', 'Last', 'Current',
  'Top', 'Most', 'Please', 'And', 'But', 'Also', 'So',
]);

function tokensOfNames(names: string[]): Set<string> {
  return new Set(names.flatMap((n) => n.toLowerCase().split(/\s+/)).filter(Boolean));
}

export function resolvePlayer(question: string, players: string[]): string | null | 'ambiguous' {
  const lower = question.toLowerCase();
  const full = players.filter((p) => lower.includes(p.toLowerCase()));
  if (full.length === 1) return full[0];
  if (full.length > 1) return 'ambiguous';
  const hits = new Set<string>();
  for (const p of players) {
    for (const token of p.toLowerCase().split(/\s+/)) {
      if (token.length >= 3 && new RegExp(`\\b${token}\\b`).test(lower)) hits.add(p);
    }
  }
  if (hits.size === 1) return [...hits][0];
  if (hits.size > 1) return 'ambiguous';
  return null;
}

function unknownName(question: string, players: string[], teams: string[]): string | null {
  const known = tokensOfNames([...players, ...teams]);
  const rest = question.trim().replace(/^\S+\s*/, '');
  for (const w of rest.match(/\b[A-Z][a-zA-Z]{2,}\b/g) ?? []) {
    if (!KNOWN_CAPS.has(w) && !known.has(w.toLowerCase())) return w;
  }
  const m = question.toLowerCase().match(/\b(?:did|has|does|have)\s+([a-z]+)\s+(?:score|scored|make|made|take|taken|took|hit|bowl|bowled|get|got)\b/);
  if (m && !STOP_NAMES.has(m[1]) && !known.has(m[1])) return m[1];
  return null;
}

export function routeQuestion(question: string, players: string[], teams: string[] = []): Routed {
  const q = question.trim();
  const lower = q.toLowerCase();

  if (FUTURE.test(lower)) return { kind: 'refuse', reason: 'I only report what has already happened in this match, so I cannot predict or advise.' };
  if (OUTSIDE.test(lower)) return { kind: 'refuse', reason: 'That is outside what I track. I only have the balls bowled in this match, so I have no career, history or advanced stats.' };

  const scopeWord: 'innings' | undefined = /\b(this|current) innings\b/.test(lower) ? 'innings' : undefined;

  const player = resolvePlayer(q, players);
  if (player === 'ambiguous') return { kind: 'refuse', reason: 'Which player do you mean? Please use the full name.' };
  if (player) return { kind: 'route', route: { intent: 'player_stats', player, scope: scopeWord ?? 'match' } };

  const unknown = unknownName(q, players, teams);
  if (unknown) return { kind: 'refuse', reason: `I have no player called ${unknown} in this match's data.` };

  const route = (intent: Intent, scope: 'match' | 'innings'): Routed => ({ kind: 'route', route: { intent, scope: scopeWord ?? scope } });

  if (/\b(top|highest|leading|best|most)\b[^?.]*\b(scorer|runs|run[- ]scorer|batter|batsman|batting)\b/.test(lower) ||
      /\bwho\b.*\b(scored|made|has scored|has made)\b.*\bmost\b/.test(lower) || /orange cap/.test(lower))
    return route('top_scorer', 'match');
  if (/\b(top|most|leading|best|highest)\b[^?.]*\b(wickets?|wicket[- ]taker|bowler)\b/.test(lower) ||
      /\bwho\b.*\b(took|taken|has taken|picked|claimed)\b.*\bwickets?\b/.test(lower) || /purple cap/.test(lower))
    return route('top_wicket_taker', 'match');
  if (/run[- ]?rate|\brpo\b|\bcrr\b|runs per over/.test(lower)) return route('run_rate', 'innings');
  if (/how many wickets|wickets? (down|fallen|lost)|wickets so far/.test(lower)) return route('wickets', 'innings');
  if (/\b(last|previous|recent|latest|this|current)\s+over\b/.test(lower)) return route('last_over', 'innings');
  if (/boundar|\bfours?\b|\bsix(es)?\b|\b4s\b|\b6s\b/.test(lower)) return route('boundaries', 'match');
  if (/\bextras?\b|\bwides?\b|no[- ]?balls?|\bbyes?\b|leg[- ]?byes?/.test(lower)) return route('extras', 'match');
  if (/\b(score|scoreboard|scorecard|total)\b|how many runs/.test(lower)) return route('score', 'innings');

  return { kind: 'unknown' };
}
