import { config } from './config';
import { LlmClient, RateLimitedLlm } from './llm';

const BASES: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1',
};

let current: LlmClient | null = null;

/** The app-wide LLM client, built once from env config. */
export function getLlm(): LlmClient {
  if (!current) {
    current = new RateLimitedLlm({
      provider: config.llmProvider,
      apiKey: config.llmApiKey,
      model: config.llmModel,
      baseUrl: config.llmBaseUrl || BASES[config.llmProvider] || '',
      rpm: config.llmRpm,
      timeoutMs: config.llmTimeoutMs,
    });
  }
  return current;
}

/** Tests swap in a fake client (or null to reset). */
export function setLlm(client: LlmClient | null): void {
  current = client;
}
