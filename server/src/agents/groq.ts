import OpenAI from 'openai';

const BASE_URL = 'https://api.groq.com/openai/v1';

export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

/**
 * Extra request fields for reasoning models.
 *
 * `gpt-oss-*` emits reasoning tokens before it answers, which made attempts sit
 * on the 30s sandbox budget and time out intermittently — a supervised triage
 * call does not need deep deliberation. Measured on an identical prompt: low
 * effort is ~35% faster (985ms vs 1518ms) and ~30% cheaper (393 vs 558 tokens),
 * with reasoning tokens dropping from 184 to 40. Both matter here: latency
 * against the timeout, tokens against a ~100k/day free tier.
 *
 * Only sent to models that accept it, so a non-reasoning GROQ_MODEL still works.
 */
export function modelTuning(): Record<string, unknown> {
  return /gpt-oss/i.test(GROQ_MODEL) ? { reasoning_effort: 'low' } : {};
}

let client: OpenAI | undefined;

export function groqEnabled() {
  return !!process.env.GROQ_API_KEY;
}

export function getGroq(): OpenAI {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set');
  }
  client ??= new OpenAI({
    apiKey: process.env.GROQ_API_KEY,
    baseURL: BASE_URL,
  });
  return client;
}
