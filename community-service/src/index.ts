// TradingGurukul community service: posts, threads, likes, follows and media (images, HLS video) for the
// web and mobile apps. It sits behind the Elysia API, which authenticates users and forwards
// /api/v1/community/* here.
import { compose, consoleLog } from './composition';
import { loadConfig } from './config';
import { ElysiaClient } from './research/elysia-client';

const config = loadConfig();
const elysia = new ElysiaClient({ baseUrl: config.elysiaUrl, secret: config.internalSecret });
const service = await compose(config, { instruments: elysia, research: elysia });

const resumed = service.media.resume();
if (resumed) consoleLog('info', `Resuming ${resumed} interrupted video encode(s)`);

const server = service.app.listen(config.port, config.host, () => {
  consoleLog('info', `listening on http://${config.host}:${config.port} (data in ${config.dataDir}, video ${service.media.videoEnabled ? 'on' : 'off'})`);
});
// A large video over a slow connection takes minutes to arrive.
server.requestTimeout = 30 * 60_000;

service.research.start();
const sweep = () => void service.media.sweep().then(n => n && consoleLog('info', `Removed ${n} unused media item(s)`)).catch(error => consoleLog('warn', 'Media sweep failed', { error: String(error) }));
sweep();
const sweeper = setInterval(sweep, 60 * 60_000);

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  clearInterval(sweeper);
  server.close();
  server.closeIdleConnections?.();
  await service.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
