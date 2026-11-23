// Local stand-in for OpenRouter's /chat/completions, for dev and e2e (no real key or network needed).
// Words in the message decide the verdict: KILLWORD → high threat, MEANWORD → medium harassment, MILDWORD → low.
import http from 'node:http';
const PORT = Number(process.env.FAKE_OR_PORT || 4010);
const verdict = (text) => {
  if (/KILLWORD/.test(text)) return { violation: true, categories: ['threats_violence'], severity: 'high', reason: 'Threat of violence' };
  if (/MEANWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'medium', reason: 'Targeted harassment' };
  if (/MILDWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'low', reason: 'Mild insult' };
  return { violation: false, categories: [], severity: 'none', reason: '' };
};
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    if (!(req.headers.authorization || '').startsWith('Bearer ')) { res.writeHead(401).end('{"error":{"code":401,"message":"No auth"}}'); return; }
    const msg = JSON.parse(body).messages?.at(-1)?.content ?? '';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'fake', model: 'fake/model', choices: [{ message: { role: 'assistant', content: JSON.stringify(verdict(msg)) } }] }));
  });
}).listen(PORT, () => console.log(`fake OpenRouter on http://localhost:${PORT}`));
