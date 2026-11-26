import { HttpError } from './http';

// ---- chatfx ---- Fun slash commands (mirror of server/src/commands.js). Randomness is server-side so a roll cannot be faked.
export const BALL_ANSWERS = [
  'It is certain', 'It is decidedly so', 'Without a doubt', 'Yes definitely', 'You may rely on it',
  'As I see it, yes', 'Most likely', 'Outlook good', 'Yes', 'Signs point to yes',
  'Reply hazy, try again', 'Ask again later', 'Better not tell you now', 'Cannot predict now', 'Concentrate and ask again',
  "Don't count on it", 'My reply is no', 'My sources say no', 'Outlook not so good', 'Very doubtful',
];
export const MAX_DICE = 10;
export const MAX_SIDES = 1000;
const COMMAND_RE = /^\/(roll|flip|8ball|shrug)(?:\s+([\s\S]*))?$/i;

/** Uniform integer in [0, n) from the Workers CSPRNG (rejection sampling, no modulo bias). */
export function randomInt(n: number): number {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

/** {body, command} for a recognised command, null for anything else (sent as normal text). Throws HttpError 400 on bad arguments. */
export function applyCommand(text: string, rand: (n: number) => number = randomInt): { body: string; command: string } | null {
  const m = COMMAND_RE.exec(text ?? '');
  if (!m) return null;
  const command = m[1].toLowerCase();
  const arg = (m[2] ?? '').trim();
  if (command === 'flip') return { command, body: `🪙 flipped **${rand(2) === 0 ? 'heads' : 'tails'}**` };
  if (command === 'shrug') return { command, body: `${arg ? `${arg} ` : ''}¯\\_(ツ)_/¯` };
  if (command === '8ball') {
    if (!arg) throw new HttpError(400, 'Ask the 8-ball a question: /8ball <question>');
    return { command, body: `🎱 *${arg}* — **${BALL_ANSWERS[rand(BALL_ANSWERS.length)]}**` };
  }
  const spec = /^(?:(\d{1,3})?d(\d{1,5}))?$/i.exec(arg);
  const n = spec?.[1] ? Number(spec[1]) : 1;
  const sides = spec?.[2] ? Number(spec[2]) : 6;
  if (!spec || n < 1 || n > MAX_DICE || sides < 1 || sides > MAX_SIDES) {
    throw new HttpError(400, `Use /roll NdM, up to ${MAX_DICE}d${MAX_SIDES} (for example /roll 2d6)`);
  }
  const rolls = Array.from({ length: n }, () => rand(sides) + 1);
  const total = rolls.reduce((a, b) => a + b, 0);
  const shown = n === 1 ? `**${total}**` : `${rolls.join(' + ')} = **${total}**`;
  return { command, body: `🎲 rolled ${n}d${sides}: ${shown}` };
}
// ---- /chatfx ----
