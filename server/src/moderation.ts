export interface Verdict {
  allowed: boolean;
  reason?: string;
}

// Layer 1: a fast local filter. Layer 2 (Day 4): an LLM classifier for what this cannot catch.
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's' };
const collapse = (s: string) => s.replace(/(.)\1+/g, '$1'); // "fuuuck" -> "fuck"

const BLOCKED_WORDS = new Set(
  [
    'fuck', 'fucker', 'motherfucker', 'shit', 'bitch', 'bastard', 'asshole', 'dickhead', 'cunt',
    'madarchod', 'behenchod', 'bhenchod', 'chutiya', 'bhosdike', 'gandu', 'harami', 'kys',
  ].map(collapse),
);
const BLOCKED_PHRASES = ['kill yourself', 'kill you', 'go die', 'hope you die'].map(collapse);

/** "f u c k" -> "fuck": merge runs of single letters so spacing tricks do not work. */
function mergeSingles(tokens: string[]): string[] {
  const out: string[] = [];
  let run = '';
  for (const t of tokens) {
    if (t.length === 1) run += t;
    else {
      if (run) { out.push(run); run = ''; }
      out.push(t);
    }
  }
  if (run) out.push(run);
  return out;
}

export function tokensOf(text: string): string[] {
  const mapped = [...text.toLowerCase()].map((ch) => LEET[ch] ?? ch).join('');
  const cleaned = mapped.replace(/[^a-z]+/g, ' ').trim();
  if (!cleaned) return [];
  return mergeSingles(cleaned.split(' ').map(collapse));
}

export function prefilter(text: string): Verdict {
  const tokens = tokensOf(text);
  if (tokens.some((t) => BLOCKED_WORDS.has(t))) return { allowed: false, reason: 'abusive language' };
  const joined = ` ${tokens.join(' ')} `;
  if (BLOCKED_PHRASES.some((p) => joined.includes(` ${p} `))) return { allowed: false, reason: 'threat or harassment' };
  return { allowed: true };
}

export async function moderate(text: string): Promise<Verdict> {
  return prefilter(text);
}
