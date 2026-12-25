/**
 * One small LLM client for the whole app. No imports, so it is easy to test.
 *
 * Two protections that matter on a free tier:
 *  - A requests-per-minute budget. Moderation / Ask / summaries are 'high' priority and may use all
 *    of it; per-ball commentary is 'low' priority and may only use a share (default 70%), so a burst
 *    of ball commentary can never starve chat moderation.
 *  - A cooldown after the provider answers 429, so we stop hammering it.
 * Every failure is an exception the caller turns into a safe fallback. The LLM never blocks the feed.
 */
export type Priority = 'high' | 'low';

export interface LlmRequest {
  system: string;
  user: string;
  json?: boolean;
  maxTokens?: number;
  priority?: Priority;
  timeoutMs?: number;
}

export interface LlmClient {
  available(): boolean;
  complete(req: LlmRequest): Promise<string>;
}

export class LlmUnavailable extends Error {}

export interface LlmOptions {
  provider: string; // 'gemini' or any OpenAI-compatible provider (groq, openrouter, openai)
  apiKey: string;
  model: string;
  baseUrl: string; // OpenAI-compatible providers only
  rpm: number;
  timeoutMs: number;
  lowPriorityShare?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const m = raw.match(/\{[\s\S]*\}/);
    return m ? (JSON.parse(m[0]) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Env values often arrive with stray quotes or spaces (pasted into a dashboard). Strip them. */
const clean = (s: string) => s.trim().replace(/^["'`]+|["'`]+$/g, '').trim();

export class RateLimitedLlm implements LlmClient {
  private calls: number[] = [];
  private cooldownUntil = 0;
  private lastWarn = 0;
  private fetchFn: typeof fetch;
  private now: () => number;
  private o: LlmOptions;
  private modelOk = true;

  constructor(options: LlmOptions) {
    this.o = {
      ...options,
      provider: clean(options.provider).toLowerCase(),
      apiKey: clean(options.apiKey),
      // the API path already contains "models/", so a pasted "models/gemini-..." would double it
      model: clean(options.model).replace(/^models\//, ''),
      baseUrl: clean(options.baseUrl),
    };
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    if (this.o.provider && this.o.apiKey) {
      // Gemini model ids are plain tokens like gemini-3.5-flash-lite. Anything else is a config mistake.
      this.modelOk = this.o.provider !== 'gemini' || !this.model() || /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(this.model());
      if (this.modelOk) console.log(`[llm] provider=${this.o.provider} model=${this.model() || '(not set)'} rpm=${this.o.rpm}`);
      else console.warn(`[llm] LLM_MODEL "${this.o.model}" is not a valid model id (use e.g. gemini-3.5-flash-lite, no quotes or spaces). AI calls are disabled.`);
    }
  }

  private model(): string {
    return this.o.model || (this.o.provider === 'gemini' ? 'gemini-3.5-flash-lite' : '');
  }

  available(): boolean {
    if (!this.o.provider || !this.o.apiKey || !this.model() || !this.modelOk) return false;
    if (this.o.provider !== 'gemini' && !this.o.baseUrl) return false;
    return this.now() >= this.cooldownUntil;
  }

  private takeBudget(priority: Priority): boolean {
    const now = this.now();
    this.calls = this.calls.filter((t) => t > now - 60_000);
    const limit = priority === 'high' ? this.o.rpm : Math.floor(this.o.rpm * (this.o.lowPriorityShare ?? 0.7));
    if (this.calls.length >= limit) return false;
    this.calls.push(now);
    return true;
  }

  private warn(msg: string): void {
    const now = this.now();
    if (now - this.lastWarn > 30_000) {
      this.lastWarn = now;
      console.warn(`[llm] ${msg}`);
    }
  }

  async complete(req: LlmRequest): Promise<string> {
    if (!this.available()) throw new LlmUnavailable('LLM not configured or cooling down');
    if (!this.takeBudget(req.priority ?? 'high')) throw new LlmUnavailable('LLM request budget used up');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs ?? this.o.timeoutMs);
    try {
      const text = this.o.provider === 'gemini' ? await this.gemini(req, ctrl.signal) : await this.openai(req, ctrl.signal);
      if (!text.trim()) throw new Error('empty response from LLM');
      return text;
    } catch (e) {
      if (ctrl.signal.aborted) throw new LlmUnavailable('LLM timeout');
      if (!(e instanceof LlmUnavailable)) this.warn(`call failed: ${(e as Error).message}`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  private async check(res: Response): Promise<void> {
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after'));
      this.cooldownUntil = this.now() + (retry > 0 ? retry * 1000 : 30_000);
      this.warn('provider returned 429, cooling down');
      throw new LlmUnavailable('LLM rate limited by provider');
    }
    if (res.status >= 500) {
      // The provider is overloaded or down (e.g. 503 "high demand"): stop calling it for a moment.
      this.cooldownUntil = this.now() + 15_000;
      this.warn(`provider returned ${res.status}, pausing AI calls for 15s`);
      throw new LlmUnavailable(`LLM provider error ${res.status}`);
    }
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  private async gemini(req: LlmRequest, signal: AbortSignal): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model())}:generateContent`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.o.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: 'user', parts: [{ text: req.user }] }],
        generationConfig: {
          maxOutputTokens: req.maxTokens ?? 300,
          ...(req.json ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });
    await this.check(res);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
  }

  private async openai(req: LlmRequest, signal: AbortSignal): Promise<string> {
    const res = await this.fetchFn(`${this.o.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify({
        model: this.model(),
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        max_tokens: req.maxTokens ?? 300,
        temperature: 0.3,
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    await this.check(res);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content ?? '';
  }
}
