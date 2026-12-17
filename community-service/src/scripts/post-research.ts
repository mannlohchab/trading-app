// Posts (or with --force replaces) the tradinggurukul.ai research note for a day through the running service:
//   bun run research:post [--day YYYY-MM-DD] [--force]
import { loadConfig } from '../config';

const config = loadConfig();
const args = process.argv.slice(2);
const dayIndex = args.indexOf('--day');
const body = { ...(dayIndex >= 0 && { day: args[dayIndex + 1] }), force: args.includes('--force') };
const host = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
const response = await fetch(`http://${host}:${config.port}/internal/research/run`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-internal-secret': config.internalSecret },
  body: JSON.stringify(body),
});
console.log(response.status, await response.text());
process.exit(response.ok ? 0 : 1);
