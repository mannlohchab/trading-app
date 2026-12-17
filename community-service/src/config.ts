// Configuration from the environment. Everything has a development default except the shared
// secret in production.
import { resolve } from 'node:path';

export type Config = ReturnType<typeof loadConfig>;

const DEV_SECRET = 'dev-community-secret';

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  const text = (name: string, fallback: string) => env[name]?.trim() || fallback;
  const number = (name: string, fallback: number, min: number, max: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be a number between ${min} and ${max}`);
    return value;
  };

  const secret = env.COMMUNITY_SERVICE_SECRET?.trim();
  if (isProduction && (!secret || secret.length < 24)) throw new Error('COMMUNITY_SERVICE_SECRET must be set (24+ characters) in production');

  return {
    isProduction,
    port: number('PORT', 4002, 0, 65535),
    host: text('HOST', '127.0.0.1'),
    internalSecret: secret || DEV_SECRET,
    dataDir: resolve(text('COMMUNITY_DATA_DIR', './data')),
    elysiaUrl: text('ELYSIA_URL', 'http://127.0.0.1:4001').replace(/\/+$/, ''),
    publicBaseUrl: text('PUBLIC_BASE_URL', 'http://localhost:4001').replace(/\/+$/, ''),
    /** Path the Elysia gateway serves media under. */
    publicMediaPath: '/api/v1/community-media',
    media: {
      imageMaxBytes: number('IMAGE_MAX_MB', 8, 1, 50) * 1024 * 1024,
      videoMaxBytes: number('VIDEO_MAX_MB', 100, 1, 2048) * 1024 * 1024,
      videoMaxSeconds: number('VIDEO_MAX_SECONDS', 600, 1, 14_400),
      videoMaxHeight: number('VIDEO_MAX_HEIGHT', 720, 360, 1080),
      transcodeConcurrency: number('VIDEO_TRANSCODE_CONCURRENCY', 1, 1, 8),
      ffmpegPath: text('FFMPEG_PATH', 'ffmpeg'),
      ffprobePath: text('FFPROBE_PATH', 'ffprobe'),
    },
    research: {
      enabled: text('DAILY_RESEARCH_ENABLED', 'true') === 'true',
      hourUtc: number('DAILY_RESEARCH_HOUR_UTC', 1, 0, 23),
    },
  };
}
