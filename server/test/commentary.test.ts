import { describe, expect, it } from 'vitest';
import { CommentaryService } from '../src/commentary';
import { cleanLine, fallbackCommentary, isGrounded } from '../src/commentaryText';
import type { LlmClient, LlmRequest } from '../src/llm';
import type { Ball } from '../src/types';

const ball = (o: Partial<Ball> = {}): Ball => ({
  seq: 1, matchId: 'm', innings: 1, over: 2, ballInOver: 1, batter: 'Arjun Mehta', bowler: 'Jack Harrison',
  runsBat: 0, extras: 0, extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null,
  commentary: null, createdAt: new Date().toISOString(), ...o,
});

const VARIANTS: Partial<Ball>[] = [
  {}, { runsBat: 1 }, { runsBat: 2 }, { runsBat: 3 }, { runsBat: 4 }, { runsBat: 6 },
  { extras: 1, extraType: 'wide', isLegal: false },
  { runsBat: 4, extras: 1, extraType: 'noball', isLegal: false },
  { extras: 2, extraType: 'bye' }, { extras: 1, extraType: 'legbye' },
  { wicket: true, wicketKind: 'bowled', dismissed: 'Arjun Mehta' },
  { wicket: true, wicketKind: 'caught', dismissed: 'Arjun Mehta' },
  { wicket: true, wicketKind: 'lbw', dismissed: 'Arjun Mehta' },
  { wicket: true, wicketKind: 'run out', dismissed: 'Arjun Mehta' },
];

describe('fallbackCommentary', () => {
  it('always produces a line that passes our own grounding check', () => {
    for (const v of VARIANTS) {
      for (let seq = 0; seq < 6; seq++) {
        const b = ball({ ...v, seq });
        const line = fallbackCommentary(b);
        expect(line.length).toBeGreaterThan(5);
        expect(/\d/.test(line)).toBe(false);
        expect(isGrounded(line, b)).toBe(true);
      }
    }
  });
});

describe('isGrounded', () => {
  const single = ball({ runsBat: 1 });
  it('accepts a faithful line', () => {
    expect(isGrounded('Arjun Mehta glides it for a single off Jack Harrison.', single)).toBe(true);
  });
  it('rejects numbers that are not in the facts', () => {
    expect(isGrounded('Arjun Mehta reaches 57 with a single.', single)).toBe(false);
    expect(isGrounded('Arjun Mehta takes 1 run.', single)).toBe(true);
  });
  it('rejects players that are not in the facts', () => {
    expect(isGrounded('Kabir Rao would have loved that single.', single)).toBe(false);
    expect(isGrounded('Liam fumbles and they take a single.', single)).toBe(false);
  });
  it('rejects claims the ball does not support', () => {
    expect(isGrounded('SIX! Massive hit.', single)).toBe(false);
    expect(isGrounded('A cracking four.', single)).toBe(false);
    expect(isGrounded('That brings up a century for Arjun Mehta.', single)).toBe(false);
    expect(isGrounded('Wicket! Arjun Mehta is out.', single)).toBe(false);
  });
  it('requires wicket language on a wicket', () => {
    const w = ball({ wicket: true, wicketKind: 'bowled', dismissed: 'Arjun Mehta' });
    expect(isGrounded('Just a quiet ball from Jack Harrison.', w)).toBe(false);
    expect(isGrounded('BOWLED! Jack Harrison knocks over Arjun Mehta.', w)).toBe(true);
  });
  it('rejects multi-line and over-long output', () => {
    expect(isGrounded('line one\nline two', single)).toBe(false);
    expect(isGrounded('x'.repeat(201), single)).toBe(false);
  });
});

describe('cleanLine', () => {
  it('takes the first line and strips quotes, markdown and prefixes', () => {
    expect(cleanLine('"Commentary: Nice shot."\nExtra')).toBe('Nice shot.');
    expect(cleanLine('**Arjun Mehta nudges a single.**')).toBe('Arjun Mehta nudges a single.');
  });
});

describe('CommentaryService', () => {
  const GOOD = 'Arjun Mehta works it away for a single.';
  const fakeLlm = (impl: (r: LlmRequest) => Promise<string>, available = true): LlmClient => ({ available: () => available, complete: impl });

  function setup(llm: LlmClient, saveResult = true, opts: { concurrency?: number; maxQueue?: number } = {}) {
    const saved: { seq: number; text: string }[] = [];
    const published: { seq: number; text: string; source: string }[] = [];
    const service = new CommentaryService({
      llm,
      save: async (b, text) => { if (saveResult) saved.push({ seq: b.seq, text }); return saveResult; },
      publish: (_m, msg) => published.push(msg as { seq: number; text: string; source: string }),
      ...opts,
    });
    return { service, saved, published };
  }

  it('uses the LLM line when it is grounded', async () => {
    const { service, saved, published } = setup(fakeLlm(async () => `"${GOOD}"`));
    service.enqueue(ball({ runsBat: 1 }));
    await service.idle();
    expect(saved[0].text).toBe(GOOD);
    expect(published[0].source).toBe('ai');
  });

  it('only sends the model facts about this ball', async () => {
    let seen: LlmRequest | null = null;
    const { service } = setup(fakeLlm(async (r) => { seen = r; return GOOD; }));
    service.enqueue(ball({ runsBat: 1 }));
    await service.idle();
    const user = JSON.parse(seen!.user);
    expect(Object.keys(user).sort()).toEqual(['batter', 'bowler', 'dismissed', 'extraType', 'extras', 'outcome', 'over', 'runsOffBat', 'wicket', 'wicketKind']);
    expect(seen!.priority).toBe('low');
  });

  it('falls back to a template when the LLM fails, is unavailable, or invents things', async () => {
    for (const llm of [
      fakeLlm(async () => { throw new Error('boom'); }),
      fakeLlm(async () => GOOD, false),
      fakeLlm(async () => 'Arjun Mehta reaches his 57 with a single.'),
    ]) {
      const { service, saved, published } = setup(llm);
      service.enqueue(ball({ runsBat: 1, seq: 4 }));
      await service.idle();
      expect(saved).toHaveLength(1);
      expect(saved[0].text).toBe(fallbackCommentary(ball({ runsBat: 1, seq: 4 })));
      expect(published[0].source).toBe('template');
    }
  });

  it('skips the LLM entirely for templateOnly (boot backfill)', async () => {
    let calls = 0;
    const { service, saved } = setup(fakeLlm(async () => { calls++; return GOOD; }));
    service.enqueue(ball(), { templateOnly: true });
    await service.idle();
    expect(calls).toBe(0);
    expect(saved).toHaveLength(1);
  });

  it('does not publish when the ball already had commentary', async () => {
    const { service, published } = setup(fakeLlm(async () => GOOD), false);
    service.enqueue(ball({ runsBat: 1 }));
    await service.idle();
    expect(published).toHaveLength(0);
  });

  it('still gives every ball a line when the LLM is slow and the queue overflows', async () => {
    const slow = fakeLlm(() => new Promise((r) => setTimeout(() => r(GOOD), 30)));
    const { service, saved } = setup(slow, true, { concurrency: 1, maxQueue: 2 });
    for (let i = 1; i <= 8; i++) service.enqueue(ball({ seq: i, runsBat: 1 }));
    await service.idle();
    expect(saved.map((s) => s.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
