// Builds the service from configuration. Tests build the same thing with a temporary data
// directory and stand-ins for the Elysia API.
import type { Config } from './config';
import { openDatabase } from './db/database';
import { createApp } from './http/app';
import { ffmpegAvailable } from './media/ffmpeg';
import { MediaService } from './media/media.service';
import { MediaStorage } from './media/storage';
import { VideoQueue } from './media/video-queue';
import { CommunityRepository } from './repository';
import { DailyResearch, type ResearchSource } from './research/daily-research';
import { CommunityService, type InstrumentResolver } from './service';

export type Log = (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>) => void;

export const consoleLog: Log = (level, message, details) => {
  const line = `[community] ${message}${details ? ` ${JSON.stringify(details)}` : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

export async function compose(config: Config, deps: { instruments: InstrumentResolver; research: ResearchSource; now?: () => number; log?: Log; databasePath?: string }) {
  const log = deps.log ?? consoleLog;
  const storage = new MediaStorage(config.dataDir);
  const db = openDatabase(deps.databasePath ?? storage.databasePath);
  const repo = new CommunityRepository(db, deps.now);

  const ffmpeg = await ffmpegAvailable(config.media);
  if (!ffmpeg) log('warn', 'ffmpeg/ffprobe not found: video uploads are off and images are stored as uploaded');
  const media = new MediaService({ repo, storage, config: config.media, ffmpeg, now: deps.now, log });
  const queue = new VideoQueue((id, signal) => media.processVideo(id, signal), config.media.transcodeConcurrency, (id, error) => log('error', 'Video job crashed', { mediaId: id, error: String(error) }));
  media.attachQueue(queue);

  const service = new CommunityService({ repo, media, instruments: deps.instruments, publicMediaPath: config.publicMediaPath, imageMaxBytes: config.media.imageMaxBytes, now: deps.now });
  const research = new DailyResearch({ repo, source: deps.research, enabled: config.research.enabled, hourUtc: config.research.hourUtc, now: deps.now, log });
  research.ensureAccount();

  const app = createApp({
    service, media, repo, storage, research, internalSecret: config.internalSecret, publicBaseUrl: config.publicBaseUrl, imageMaxBytes: config.media.imageMaxBytes, log,
    status: () => ({ encoding: queue.size }),
  });

  return {
    app, db, repo, storage, media, queue, service, research,
    async close() {
      research.stop();
      await queue.stop();
      db.close();
    },
  };
}
