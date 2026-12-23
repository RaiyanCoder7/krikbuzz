/**
 * Sliding-window limiter: at most `limit` allowed hits per key in any `windowMs` window.
 * In memory, so it is per server instance. With 2+ instances (G1) move it to Redis.
 * Rejected attempts are not recorded, so a spammer is not punished beyond the window.
 */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(private limit: number, private windowMs: number) {
    const t = setInterval(() => this.prune(Date.now()), windowMs * 6);
    t.unref();
  }

  check(key: string, now: number = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return { allowed: false, retryAfterMs: recent[0] + this.windowMs - now };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterMs: 0 };
  }

  prune(now: number): void {
    for (const [key, times] of this.hits) {
      const recent = times.filter((t) => t > now - this.windowMs);
      if (recent.length) this.hits.set(key, recent);
      else this.hits.delete(key);
    }
  }
}
