import { describe, expect, it } from 'vitest';
import { prefilter } from '../src/moderation';

describe('prefilter', () => {
  it('allows normal cricket chat', () => {
    for (const t of [
      'What a six!', 'Great shot, Rohan!', 'That wicket was a killer delivery',
      'Scunthorpe is a town', 'Class act from the opener', 'India will win this 100%',
    ]) expect(prefilter(t).allowed, t).toBe(true);
  });

  it('blocks abuse, including simple obfuscation', () => {
    for (const t of ['you fuck', 'you are a b1tch', 'FUUUUCK this', 'f u c k', 'f.u.c.k', 'sh!t'.replace('!', '1'), 'kys', 'go kill yourself']) {
      expect(prefilter(t).allowed, t).toBe(false);
    }
  });

  it('blocks Hindi abuse', () => {
    expect(prefilter('tu chutiya hai').allowed).toBe(false);
  });

  it('gives a reason', () => {
    expect(prefilter('you bastard').reason).toBeTruthy();
  });
});
