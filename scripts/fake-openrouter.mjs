// Local stand-in for BOTH free AI providers, for dev and e2e (no key, no network, no cost):
//   OpenRouter:        POST /chat/completions                 (set OPENROUTER_BASE_URL=http://localhost:4010)
//   Google AI Studio:  POST /models/<model>:generateContent   (set GEMINI_BASE_URL=http://localhost:4010)
// Words in a message decide its verdict: KILLWORD → high threat, MEANWORD → medium harassment, MILDWORD → low.
// Env: FAKE_OR_PORT (4010), FAKE_FAIL_OPENROUTER=429|500 to simulate an exhausted/broken primary.
import http from 'node:http';

const PORT = Number(process.env.FAKE_OR_PORT || 4010);
const verdict = (text) => {
  if (/KILLWORD/.test(text)) return { violation: true, categories: ['threats_violence'], severity: 'high', reason: 'Threat of violence' };
  if (/MEANWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'medium', reason: 'Targeted harassment' };
  if (/MILDWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'low', reason: 'Mild insult' };
  return { violation: false, categories: [], severity: 'none', reason: '' };
};
// Parse "<<<MESSAGE id=N\n...\nMESSAGE>>>" blocks out of the prompt and answer each one.
const answer = (prompt) => {
  const results = [...String(prompt).matchAll(/<<<MESSAGE id=(\d+)\n([\s\S]*?)\nMESSAGE>>>/g)]
    .map(([, id, text]) => ({ id: Number(id), ...verdict(text) }));
  return JSON.stringify({ results });
};
export const stats = { openrouter: 0, gemini: 0 };

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/__stats') return json(200, stats);
    let payload = {};
    try { payload = JSON.parse(body || '{}'); } catch { return json(400, { error: { code: 400, message: 'bad json' } }); }

    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      stats.openrouter++;
      if (!(req.headers.authorization || '').startsWith('Bearer ')) return json(401, { error: { code: 401, message: 'No auth' } });
      const fail = Number(process.env.FAKE_FAIL_OPENROUTER || 0);
      if (fail) return json(fail, { error: { code: fail, message: fail === 429 ? 'Rate limit exceeded: free-models-per-day' : 'upstream error' } });
      const prompt = (payload.messages || []).map((m) => m.content).join('\n');
      return json(200, { id: 'fake', model: payload.model, choices: [{ message: { role: 'assistant', content: answer(prompt) } }] });
    }
    const g = req.url.match(/\/models\/([^/:]+):generateContent$/);
    if (req.method === 'POST' && g) {
      stats.gemini++;
      if (!req.headers['x-goog-api-key']) return json(403, { error: { code: 403, message: 'API key missing' } });
      const prompt = (payload.contents || []).flatMap((c) => c.parts || []).map((p) => p.text).join('\n');
      return json(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }, { text: answer(prompt) }] } }] });
    }
    res.writeHead(404).end();
  });
}).listen(PORT, () => console.log(`fake AI providers (OpenRouter + Gemini) on http://localhost:${PORT}`));
