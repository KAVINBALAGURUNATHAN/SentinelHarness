// Dev-only: what is Groq actually returning? `node scripts/probe-groq.mjs`
import 'dotenv/config';
import OpenAI from 'openai';

const client = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: 'https://api.groq.com/openai/v1',
});
const model = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

async function probe(label, body) {
  try {
    const r = await client.chat.completions.create({ model, ...body });
    const m = r.choices[0]?.message;
    console.log(`${label}: OK`);
    console.log('  content:', JSON.stringify(m?.content)?.slice(0, 220));
    if (m?.tool_calls?.length) {
      console.log('  tool_calls:', m.tool_calls.map((t) => t.function?.name).join(', '));
    }
  } catch (err) {
    console.log(`${label}: ERROR status=${err.status}`);
    console.log('  ', String(err.message).slice(0, 300));
  }
}

await probe('plain', {
  messages: [{ role: 'user', content: 'Reply with only the word OK.' }],
  max_tokens: 10,
});

await probe('with-tools', {
  messages: [{ role: 'user', content: 'Look up reputation for 185.220.101.47.' }],
  max_tokens: 200,
  tools: [
    {
      type: 'function',
      function: {
        name: 'lookup_ip_reputation',
        description: 'Threat-intel reputation lookup for an IPv4 address.',
        parameters: {
          type: 'object',
          properties: { ip: { type: 'string' } },
          additionalProperties: true,
        },
      },
    },
  ],
});
