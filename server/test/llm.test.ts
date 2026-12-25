import { describe, expect, it } from 'vitest';
import { LlmUnavailable, parseJsonObject, RateLimitedLlm } from '../src/llm';

const resp = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  }) as unknown as Response;

const geminiOk = (text: string) => async () => resp({ candidates: [{ content: { parts: [{ text }] } }] });
const base = { provider: 'gemini', apiKey: 'k', model: '', baseUrl: '', rpm: 10, timeoutMs: 1000 };
const failure = (p: Promise<unknown>) => p.then(() => null, (e) => e);

describe('RateLimitedLlm', () => {
  it('is unavailable without a key, provider or (for non-gemini) base URL', async () => {
    expect(new RateLimitedLlm({ ...base, apiKey: '' }).available()).toBe(false);
    expect(new RateLimitedLlm({ ...base, provider: '' }).available()).toBe(false);
    expect(new RateLimitedLlm({ ...base, provider: 'groq', model: 'm', baseUrl: '' }).available()).toBe(false);
    const err = await failure(new RateLimitedLlm({ ...base, apiKey: '' }).complete({ system: 's', user: 'u' }));
    expect(err instanceof LlmUnavailable).toBe(true);
  });

  it('calls Gemini with the default model and returns the text', async () => {
    let url = '';
    let key = '';
    const llm = new RateLimitedLlm({
      ...base,
      fetchFn: (async (u: string, init: { headers: Record<string, string> }) => {
        url = u; key = init.headers['x-goog-api-key'];
        return resp({ candidates: [{ content: { parts: [{ text: 'hello ' }, { text: 'world' }] } }] });
      }) as unknown as typeof fetch,
    });
    expect(await llm.complete({ system: 's', user: 'u' })).toBe('hello world');
    expect(url).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(key).toBe('k');
  });

  it('calls an OpenAI-compatible provider (Groq, OpenRouter...)', async () => {
    let auth = '';
    const llm = new RateLimitedLlm({
      ...base, provider: 'groq', model: 'some-model', baseUrl: 'https://api.example.com/openai/v1/',
      fetchFn: (async (u: string, init: { headers: Record<string, string> }) => {
        auth = init.headers.authorization;
        expect(u).toBe('https://api.example.com/openai/v1/chat/completions');
        return resp({ choices: [{ message: { content: '{"ok":true}' } }] });
      }) as unknown as typeof fetch,
    });
    expect(await llm.complete({ system: 's', user: 'u', json: true })).toBe('{"ok":true}');
    expect(auth).toBe('Bearer k');
  });

  it('keeps a reserve: low priority may use 70% of the budget, high priority all of it', async () => {
    const llm = new RateLimitedLlm({ ...base, rpm: 10, now: () => 1000, fetchFn: geminiOk('x') as unknown as typeof fetch });
    for (let i = 0; i < 7; i++) await llm.complete({ system: 's', user: 'u', priority: 'low' });
    const eighthLow = await failure(llm.complete({ system: 's', user: 'u', priority: 'low' }));
    expect(eighthLow instanceof LlmUnavailable).toBe(true);
    for (let i = 0; i < 3; i++) await llm.complete({ system: 's', user: 'u', priority: 'high' });
    const eleventh = await failure(llm.complete({ system: 's', user: 'u', priority: 'high' }));
    expect(eleventh instanceof LlmUnavailable).toBe(true);
  });

  it('frees the budget after a minute', async () => {
    let now = 1000;
    const llm = new RateLimitedLlm({ ...base, rpm: 2, now: () => now, fetchFn: geminiOk('x') as unknown as typeof fetch });
    await llm.complete({ system: 's', user: 'u' });
    await llm.complete({ system: 's', user: 'u' });
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
    now += 61_000;
    expect(await llm.complete({ system: 's', user: 'u' })).toBe('x');
  });

  it('cools down after a provider 429', async () => {
    let now = 1000;
    const llm = new RateLimitedLlm({ ...base, now: () => now, fetchFn: (async () => resp({}, 429, { 'retry-after': '20' })) as unknown as typeof fetch });
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
    expect(llm.available()).toBe(false);
    now += 21_000;
    expect(llm.available()).toBe(true);
  });

  it('pauses for a while after a provider 5xx (overloaded)', async () => {
    let now = 1000;
    let calls = 0;
    const llm = new RateLimitedLlm({ ...base, now: () => now, fetchFn: (async () => { calls++; return resp({ error: 'high demand' }, 503); }) as unknown as typeof fetch });
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
    expect(llm.available()).toBe(false);
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
    expect(calls).toBe(1); // the second attempt never reached the provider
    now += 16_000;
    expect(llm.available()).toBe(true);
  });

  it('turns a timeout into LlmUnavailable', async () => {
    const llm = new RateLimitedLlm({
      ...base, timeoutMs: 20,
      fetchFn: ((_u: string, init: { signal: AbortSignal }) =>
        new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch,
    });
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
  });
});

describe('config hygiene', () => {
  it('cleans quotes, spaces and a models/ prefix from the model, and quotes from the key', async () => {
    let url = '';
    let key = '';
    const llm = new RateLimitedLlm({
      ...base, provider: ' Gemini ', apiKey: ' "abc123" ', model: ' "models/gemini-3.5-flash-lite" ',
      fetchFn: (async (u: string, init: { headers: Record<string, string> }) => {
        url = u; key = init.headers['x-goog-api-key'];
        return resp({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
      }) as unknown as typeof fetch,
    });
    expect(await llm.complete({ system: 's', user: 'u' })).toBe('ok');
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    expect(key).toBe('abc123');
  });

  it('treats an invalid Gemini model id as a config error instead of calling the API', async () => {
    let called = false;
    const llm = new RateLimitedLlm({ ...base, model: 'gemini 3.5 flash lite', fetchFn: (async () => { called = true; return resp({}); }) as unknown as typeof fetch });
    expect(llm.available()).toBe(false);
    expect((await failure(llm.complete({ system: 's', user: 'u' }))) instanceof LlmUnavailable).toBe(true);
    expect(called).toBe(false);
  });

  it('still allows OpenRouter style model ids with a slash and a colon', () => {
    const llm = new RateLimitedLlm({ ...base, provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct:free' });
    expect(llm.available()).toBe(true);
  });
});

describe('parseJsonObject', () => {
  it('finds the JSON object inside fenced or chatty output', () => {
    expect(parseJsonObject('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonObject('Sure! {"block": true} done')).toEqual({ block: true });
  });
  it('returns null for garbage', () => {
    expect(parseJsonObject('no json here')).toBe(null);
    expect(parseJsonObject('{broken')).toBe(null);
  });
});
