import { AUSTRALIA, INDIA } from './engine';

/**
 * Guardrails that turn "the model might invent things" into "invented things are rejected".
 * Rule: any number the model writes must already appear in the facts we gave it, and it may only
 * name players that are in those facts. If a check fails, the caller uses a template instead.
 */
export const numbersIn = (s: string): string[] => s.match(/\d+(?:\.\d+)?/g) ?? [];

export function allowedNumbers(facts: unknown): Set<string> {
  return new Set(numbersIn(JSON.stringify(facts)));
}

export function numbersGrounded(text: string, allowed: Set<string>): boolean {
  return numbersIn(text).every((n) => allowed.has(n));
}

const SQUAD_NAMES = [...INDIA, ...AUSTRALIA];

/** True if the text names a squad player (full name, first name or surname) that is not in allowedNames. */
export function mentionsForeignPlayer(text: string, allowedNames: string[]): boolean {
  const lower = text.toLowerCase();
  const allowedTokens = new Set(allowedNames.flatMap((n) => n.toLowerCase().split(/\s+/)));
  for (const full of SQUAD_NAMES) {
    for (const token of full.toLowerCase().split(/\s+/)) {
      if (token.length < 4 || allowedTokens.has(token)) continue;
      if (new RegExp(`\\b${token}\\b`).test(lower)) return true;
    }
  }
  return false;
}
