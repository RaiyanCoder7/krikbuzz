import { describe, expect, it } from 'vitest';
import { bucketOf, pointsFor } from '../src/bucket';

describe('bucketOf', () => {
  it('uses the boundaries 0-5, 6-10, 11+', () => {
    expect(bucketOf(0)).toBe('0-5');
    expect(bucketOf(5)).toBe('0-5');
    expect(bucketOf(6)).toBe('6-10');
    expect(bucketOf(10)).toBe('6-10');
    expect(bucketOf(11)).toBe('11+');
    expect(bucketOf(36)).toBe('11+');
  });
});

describe('pointsFor', () => {
  it('gives 10 for the right bucket', () => {
    expect(pointsFor('0-5', 3)).toBe(10);
    expect(pointsFor('6-10', 8)).toBe(10);
    expect(pointsFor('11+', 14)).toBe(10);
  });
  it('gives 3 for a neighbouring bucket', () => {
    expect(pointsFor('6-10', 3)).toBe(3);
    expect(pointsFor('0-5', 8)).toBe(3);
    expect(pointsFor('11+', 8)).toBe(3);
    expect(pointsFor('6-10', 14)).toBe(3);
  });
  it('gives 0 when two buckets away', () => {
    expect(pointsFor('0-5', 14)).toBe(0);
    expect(pointsFor('11+', 2)).toBe(0);
  });
});
