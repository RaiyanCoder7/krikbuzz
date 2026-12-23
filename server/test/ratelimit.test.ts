import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '../src/ratelimit';

describe('SlidingWindowLimiter (5 per 10s)', () => {
  it('allows 5 and blocks the 6th, with a retry hint', () => {
    const l = new SlidingWindowLimiter(5, 10_000);
    for (let i = 0; i < 5; i++) expect(l.check('u1', 1000 + i).allowed).toBe(true);
    const sixth = l.check('u1', 1005);
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterMs).toBe(1000 + 10_000 - 1005);
  });

  it('frees a slot as the window slides', () => {
    const l = new SlidingWindowLimiter(5, 10_000);
    for (let i = 0; i < 5; i++) l.check('u1', 1000);
    expect(l.check('u1', 10_999).allowed).toBe(false);
    expect(l.check('u1', 11_001).allowed).toBe(true);
  });

  it('limits each user separately', () => {
    const l = new SlidingWindowLimiter(5, 10_000);
    for (let i = 0; i < 5; i++) l.check('u1', 1000);
    expect(l.check('u1', 1001).allowed).toBe(false);
    expect(l.check('u2', 1001).allowed).toBe(true);
  });

  it('does not count rejected attempts against the user', () => {
    const l = new SlidingWindowLimiter(2, 1000);
    l.check('u', 0); l.check('u', 1);
    for (let i = 0; i < 50; i++) l.check('u', 500);
    expect(l.check('u', 1001).allowed).toBe(true);
  });
});
