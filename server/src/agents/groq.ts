import OpenAI from 'openai';

const BASE_URL = 'https://api.groq.com/openai/v1';

export const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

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
