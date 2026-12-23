export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export function bucketOf(runs: number): Bucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for a neighbouring bucket, 0 otherwise. */
export function pointsFor(predicted: Bucket, actualRuns: number): number {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketOf(actualRuns)));
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}
