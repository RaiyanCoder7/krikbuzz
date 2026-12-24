import { describe, expect, it } from 'vitest';
import { routeQuestion } from '../src/askRouter';
import { renderAnswer } from '../src/ask';

const PLAYERS = ['Arjun Mehta', 'Kabir Rao', 'Jack Harrison', 'Liam Cooper'];
const TEAMS = ['India', 'Australia'];
const route = (q: string) => routeQuestion(q, PLAYERS, TEAMS);

describe('routeQuestion: answerable questions', () => {
  const cases: [string, string, 'match' | 'innings'][] = [
    ['Who is the top scorer?', 'top_scorer', 'match'],
    ['who has scored the most runs', 'top_scorer', 'match'],
    ['highest run scorer?', 'top_scorer', 'match'],
    ['Who is the top scorer for India?', 'top_scorer', 'match'],
    ['Who has taken the most wickets?', 'top_wicket_taker', 'match'],
    ['best bowler', 'top_wicket_taker', 'match'],
    ["What's the score?", 'score', 'innings'],
    ['what is the run rate', 'run_rate', 'innings'],
    ['How many wickets have fallen?', 'wickets', 'innings'],
    ['how many runs in the last over', 'last_over', 'innings'],
    ['How many sixes have been hit?', 'boundaries', 'match'],
    ['how many extras', 'extras', 'match'],
    ['top scorer this innings', 'top_scorer', 'innings'],
  ];
  for (const [q, intent, scope] of cases) {
    it(`${q} -> ${intent}`, () => {
      const r = route(q);
      expect(r.kind).toBe('route');
      if (r.kind === 'route') {
        expect(r.route.intent).toBe(intent);
        expect(r.route.scope).toBe(scope);
      }
    });
  }

  it('resolves a player by full name or first name', () => {
    const a = route('How many runs has Arjun Mehta scored?');
    const b = route('how is kabir doing');
    expect(a.kind === 'route' && a.route.intent === 'player_stats' && a.route.player).toBe('Arjun Mehta');
    expect(b.kind === 'route' && b.route.player).toBe('Kabir Rao');
  });
});

describe('routeQuestion: refusals', () => {
  const refused = [
    'Who will win the match?',
    'Will India chase this down?',
    "What is Virat Kohli's career average?",
    'What is the weather like?',
    'Why did he get out?',
    "What's his strike rate?",
    'How many runs has Kohli scored?',
    'has kohli scored a lot',
  ];
  for (const q of refused) {
    it(`refuses: ${q}`, () => {
      expect(route(q).kind).toBe('refuse');
    });
  }

  it('does not guess when it cannot tell (unknown, not a made-up answer)', () => {
    expect(route('Tell me a joke').kind).toBe('unknown');
  });
});

describe('renderAnswer only states numbers it was given', () => {
  const ctx = { totalBalls: 40, currentInnings: 2 };
  it('top scorer', () => {
    const a = renderAnswer({ intent: 'top_scorer', scope: 'match' }, { kind: 'top_scorer', rows: [{ name: 'Arjun Mehta', runs: 11, fours: 1, sixes: 1 }, { name: 'Kabir Rao', runs: 2, fours: 0, sixes: 0 }] }, ctx);
    expect(a).toBe('Arjun Mehta is the top scorer with 11 runs (1 four, 1 six) across all 40 deliveries recorded in this match.');
  });
  it('ties are reported as ties', () => {
    const a = renderAnswer({ intent: 'top_scorer', scope: 'match' }, { kind: 'top_scorer', rows: [{ name: 'A', runs: 5, fours: 0, sixes: 0 }, { name: 'B', runs: 5, fours: 0, sixes: 0 }] }, ctx);
    expect(a).toContain('A and B are level at the top with 5 runs each');
  });
  it('score and run rate', () => {
    const f = { kind: 'score' as const, team: 'Australia', runs: 17, wickets: 1, overs: '1.1', runRate: 14.57, legalBalls: 7 };
    expect(renderAnswer({ intent: 'score', scope: 'innings' }, f, ctx)).toBe('Australia are 17/1 after 1.1 overs in innings 2, a run rate of 14.57.');
    expect(renderAnswer({ intent: 'run_rate', scope: 'innings' }, f, ctx)).toBe('The run rate in innings 2 is 14.57 (17 runs from 1.1 overs).');
  });
  it('last over in progress', () => {
    const a = renderAnswer({ intent: 'last_over', scope: 'innings' }, { kind: 'last_over', over: 3, runs: 8, wickets: 1, legal: 4 }, ctx);
    expect(a).toBe('Over 3 of innings 2: 8 runs and 1 wicket from 4 legal balls so far (the over is still in progress).');
  });
  it('says so when nothing has happened', () => {
    expect(renderAnswer({ intent: 'score', scope: 'innings' }, { kind: 'empty' }, ctx)).toContain('No balls have been bowled');
  });
  it('player with batting and bowling', () => {
    const a = renderAnswer({ intent: 'player_stats', player: 'X', scope: 'match' }, { kind: 'player', name: 'X', bat: { runs: 3, balls: 2, fours: 0, sixes: 0, outs: 1 }, bowl: { overs: '1.2', conceded: 9, wickets: 0 } }, ctx);
    expect(a).toContain('X has 3 runs off 2 balls');
    expect(a).toContain('dismissed 1 time');
    expect(a).toContain('X has bowled 1.2 overs, conceding 9 runs for 0 wickets');
  });
});
