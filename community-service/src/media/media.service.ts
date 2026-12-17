// Uploads: checks what a file really is, stores images (cleaned of metadata) and turns videos into
// HLS: a 360p rendition plus the best the source allows, cut into 4-second segments behind one
// master playlist, with a poster frame. Encoding runs in the background (VideoQueue).
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../config';
import { IMAGE_EXTENSION, imageDimensions, masterPlaylist, selectRenditions, sniffImageType, sniffVideoContainer, type ImageType, type VideoContainer } from '../domain/media';
import { RATE_LIMITS } from '../domain/rules';
import type { CommunityRepository, MediaRecord } from '../repository';
import { encodeRendition, extractPoster, FfmpegError, probeImage, probeVideo, sanitizeImage } from './ffmpeg';
import type { MediaStorage } from './storage';
import type { VideoQueue } from './video-queue';

export type MediaErrorCode = 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE' | 'RATE_LIMITED' | 'UNAVAILABLE';

export class MediaError extends Error {
  constructor(readonly code: MediaErrorCode, message: string) {
    super(message);
    this.name = 'MediaError';
  }
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
const IMAGE_DEMUXER: Record<ImageType, string> = { 'image/jpeg': 'jpeg_pipe', 'image/png': 'png_pipe', 'image/webp': 'webp_pipe', 'image/gif': 'gif' };
/** Longest side of a stored image. */
const IMAGE_MAX_SIDE = 2048;
/**
 * Largest picture accepted. A PNG of a few hundred kilobytes can declare a huge canvas, and decoding
 * it takes about 4 bytes of memory per pixel, so the size is checked before anything is decoded.
 */
const IMAGE_MAX_UPLOAD_SIDE = 12_000;
const IMAGE_MAX_UPLOAD_PIXELS = 40_000_000;
/** Images decoded at the same time; the rest wait their turn. */
const IMAGE_DECODES = 2;
const HOUR_MS = 3_600_000;

type Log = (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>) => void;

export class MediaService {
  private queue: VideoQueue | null = null;
  /** Upload attempts per person in the last hour, so uploading and discarding in a loop is limited too. */
  private readonly attempts = new Map<string, number[]>();
  private decoding = 0;
  private readonly waitingToDecode: (() => void)[] = [];

  constructor(private readonly deps: {
    repo: CommunityRepository;
    storage: MediaStorage;
    config: Config['media'];
    /** False when ffmpeg is not installed: images are stored as uploaded and videos are refused. */
    ffmpeg: boolean;
    now?: () => number;
    log?: Log;
  }) {}

  private get repo() { return this.deps.repo; }
  private get config() { return this.deps.config; }
  private log: Log = (level, message, details) => this.deps.log?.(level, message, details);

  attachQueue(queue: VideoQueue) { this.queue = queue; }

  get videoEnabled() { return this.deps.ffmpeg; }

  /** Largest request body an upload may have (the bigger of the image and video limits). */
  get maxUploadBytes() { return Math.max(this.config.imageMaxBytes, this.deps.ffmpeg ? this.config.videoMaxBytes : 0); }

  /** Queues videos whose encoding was interrupted by a restart. */
  resume(): number {
    const pending = this.repo.processingMedia();
    for (const m of pending) this.queue?.enqueue(m.id);
    return pending.length;
  }

  private checkRate(ownerId: string) {
    if (this.repo.isSystemUser(ownerId)) return;
    const now = (this.deps.now ?? Date.now)();
    const since = now - HOUR_MS;
    const recent = (this.attempts.get(ownerId) ?? []).filter(at => at >= since);
    // Stored uploads survive a restart; attempts also count files that were refused or discarded.
    if (Math.max(recent.length, this.repo.countUploadsSince(ownerId, since)) >= RATE_LIMITS.uploadsPerHour) {
      this.attempts.set(ownerId, recent);
      throw new MediaError('RATE_LIMITED', `You can upload up to ${RATE_LIMITS.uploadsPerHour} files an hour. Try again later.`);
    }
    recent.push(now);
    this.attempts.set(ownerId, recent);
    if (this.attempts.size > 5000) for (const [id, times] of this.attempts) if (!times.some(at => at >= since)) this.attempts.delete(id);
  }

  /** Runs `work` when one of the image-decoding slots is free. */
  private async decodeSlot<T>(work: () => Promise<T>): Promise<T> {
    if (this.decoding >= IMAGE_DECODES) await new Promise<void>(resolve => this.waitingToDecode.push(resolve));
    else this.decoding++;
    try {
      return await work();
    } finally {
      const next = this.waitingToDecode.shift();
      // The slot passes straight to the next in line; it is only given back when nobody is waiting.
      if (next) next();
      else this.decoding--;
    }
  }

  /**
   * Takes ownership of an uploaded temporary file: it ends up in the media folder or is deleted.
   * Images are ready at once; a video comes back `processing` and is encoded in the background.
   */
  async ingestUpload(ownerId: string, tmpPath: string, size: number): Promise<MediaRecord> {
    try {
      this.checkRate(ownerId);
      if (size <= 0) throw new MediaError('VALIDATION_ERROR', 'The file is empty.');
      const head = new Uint8Array(32);
      const handle = await open(tmpPath, 'r');
      try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }

      const imageType = sniffImageType(head);
      if (imageType) {
        if (size > this.config.imageMaxBytes) throw new MediaError('PAYLOAD_TOO_LARGE', `Images must be under ${megabytes(this.config.imageMaxBytes)}.`);
        return await this.decodeSlot(() => this.storeImage(ownerId, tmpPath, imageType, size));
      }
      const container = sniffVideoContainer(head);
      if (container) {
        if (!this.deps.ffmpeg) throw new MediaError('UNAVAILABLE', 'Video uploads are not available on this server.');
        if (size > this.config.videoMaxBytes) throw new MediaError('PAYLOAD_TOO_LARGE', `Videos must be under ${megabytes(this.config.videoMaxBytes)}.`);
        return await this.acceptVideo(ownerId, tmpPath, container, size);
      }
      throw new MediaError('VALIDATION_ERROR', 'Attach a JPEG, PNG, WebP or GIF image, or an MP4, MOV or WebM video.');
    } finally {
      await rm(tmpPath, { force: true });
    }
  }

  /** An image that arrived inside a JSON body (older app builds send a data URL). */
  async ingestImageBytes(ownerId: string, bytes: Uint8Array): Promise<MediaRecord> {
    const tmp = this.deps.storage.tmpFile();
    await writeFile(tmp, bytes);
    return this.ingestUpload(ownerId, tmp, bytes.length);
  }

  private async storeImage(ownerId: string, tmpPath: string, type: ImageType, size: number): Promise<MediaRecord> {
    const id = crypto.randomUUID();
    const dir = this.deps.storage.dir(id);
    const file = `image.${IMAGE_EXTENSION[type]}`;
    const target = join(dir, file);
    // Read from the file's header bytes: nothing is decoded until the size is known to be safe.
    const declared = imageDimensions(new Uint8Array(await readFile(tmpPath)), type);
    if (!declared) throw new MediaError('VALIDATION_ERROR', 'The image could not be read. Try another file.');
    if (declared.width > IMAGE_MAX_UPLOAD_SIDE || declared.height > IMAGE_MAX_UPLOAD_SIDE || declared.width * declared.height > IMAGE_MAX_UPLOAD_PIXELS) {
      throw new MediaError('VALIDATION_ERROR', `That image is too large (${declared.width} × ${declared.height} pixels). Images can be up to ${IMAGE_MAX_UPLOAD_PIXELS / 1_000_000} megapixels.`);
    }
    await mkdir(dir, { recursive: true });
    try {
      let dimensions: { width: number; height: number } | null = null;
      // GIFs are kept as uploaded (they may be animated, and carry no camera metadata).
      let cleaned = false;
      if (this.deps.ffmpeg && type !== 'image/gif') {
        try {
          await sanitizeImage(this.config, tmpPath, IMAGE_DEMUXER[type], target, IMAGE_MAX_SIDE);
          cleaned = true;
        } catch (error) {
          // ffmpeg cannot decode animated WebP; those are kept as uploaded. A JPEG or PNG it cannot read is broken.
          if (type !== 'image/webp') throw new MediaError('VALIDATION_ERROR', 'The image could not be read. Try another file.');
          this.log('warn', 'WebP kept as uploaded', { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (!cleaned) await rename(tmpPath, target);
      if (this.deps.ffmpeg) dimensions = await probeImage(this.config, target, IMAGE_DEMUXER[type]);
      return this.repo.insertMedia({ id, ownerId, kind: 'image', status: 'ready', file, byteSize: size, width: dimensions?.width ?? null, height: dimensions?.height ?? null, durationMs: null });
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  private async acceptVideo(ownerId: string, tmpPath: string, container: VideoContainer, size: number): Promise<MediaRecord> {
    let probe;
    try {
      probe = await probeVideo(this.config, tmpPath, container);
    } catch {
      throw new MediaError('VALIDATION_ERROR', 'The video could not be read. Upload an MP4, MOV or WebM file.');
    }
    if (!probe.video) throw new MediaError('VALIDATION_ERROR', 'That file has no video in it.');
    if (probe.durationSeconds <= 0) throw new MediaError('VALIDATION_ERROR', 'The video could not be read. Upload an MP4, MOV or WebM file.');
    if (probe.durationSeconds > this.config.videoMaxSeconds) {
      throw new MediaError('VALIDATION_ERROR', `Videos can be up to ${Math.round(this.config.videoMaxSeconds / 60)} minutes long.`);
    }
    if (probe.video.width > 7680 || probe.video.height > 7680 || probe.video.width < 16 || probe.video.height < 16) {
      throw new MediaError('VALIDATION_ERROR', 'That video size is not supported.');
    }

    const id = crypto.randomUUID();
    const dir = this.deps.storage.dir(id);
    const sourceFile = `source.${container === 'mov' ? 'mp4' : 'mkv'}`;
    await mkdir(dir, { recursive: true });
    try {
      await rename(tmpPath, join(dir, sourceFile));
      const media = this.repo.insertMedia({
        id, ownerId, kind: 'video', status: 'processing', file: null, sourceFormat: container, sourceFile, byteSize: size,
        width: probe.video.width, height: probe.video.height, durationMs: Math.round(probe.durationSeconds * 1000),
      });
      this.queue?.enqueue(id);
      return media;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /** The background job: source file → poster, HLS renditions and the master playlist. */
  async processVideo(mediaId: string, signal: AbortSignal): Promise<void> {
    const media = this.repo.media(mediaId);
    if (!media || media.status !== 'processing' || !media.sourceFile || !media.sourceFormat) return;
    const dir = this.deps.storage.dir(mediaId);
    const source = join(dir, media.sourceFile);
    const format = media.sourceFormat as VideoContainer;
    const started = Date.now();
    try {
      const probe = await probeVideo(this.config, source, format);
      if (!probe.video) throw new FfmpegError('The file has no video stream');
      const renditions = selectRenditions(probe.video, this.config.videoMaxHeight);
      const top = renditions.at(-1)!;
      const duration = Math.min(probe.durationSeconds, this.config.videoMaxSeconds);

      await extractPoster(this.config, source, format, join(dir, 'poster.jpg'), Math.min(1, duration / 2), top);

      const encoded = [];
      let lastReported = -1;
      for (const [index, rendition] of renditions.entries()) {
        const { videoCodec } = await encodeRendition(this.config, {
          source, format, directory: dir, rendition, hasAudio: probe.hasAudio, durationSeconds: probe.durationSeconds, maxSeconds: this.config.videoMaxSeconds,
          // Generous: a slow machine encodes at a fraction of real time.
          timeoutMs: Math.max(120_000, duration * 30_000),
          signal,
          onProgress: fraction => {
            const percent = Math.min(99, Math.floor(((index + fraction) / renditions.length) * 100));
            if (percent >= lastReported + 2) { lastReported = percent; this.repo.setMediaProgress(mediaId, percent); }
          },
        });
        encoded.push({ ...rendition, hasAudio: probe.hasAudio, videoCodec });
      }
      await writeFile(join(dir, 'master.m3u8'), masterPlaylist(encoded));
      await rm(source, { force: true });

      // The upload may have been discarded while it was encoding.
      if (!this.repo.media(mediaId)) { await rm(dir, { recursive: true, force: true }); return; }
      this.repo.finishMedia(mediaId, { file: 'master.m3u8', width: top.width, height: top.height, durationMs: Math.round(duration * 1000) });
      this.log('info', 'Video encoded', { mediaId, renditions: renditions.map(r => `${r.width}x${r.height}`), seconds: Math.round((Date.now() - started) / 100) / 10 });
    } catch (error) {
      // Stopped by a shutdown: the row stays `processing` and the next start encodes it again.
      if (signal.aborted) return;
      if (!this.repo.media(mediaId)) { await rm(dir, { recursive: true, force: true }); return; }
      this.repo.failMedia(mediaId, 'This video could not be processed.');
      await rm(dir, { recursive: true, force: true });
      this.log('error', 'Video encoding failed', { mediaId, error: error instanceof Error ? error.message : String(error), stderr: error instanceof FfmpegError ? error.stderr.slice(-600) : undefined });
    }
  }

  /** Discards an upload that was not posted. */
  async discard(ownerId: string, mediaId: string): Promise<boolean> {
    if (!this.repo.deleteUnattachedMedia(mediaId, ownerId)) return false;
    await this.deps.storage.remove(mediaId);
    return true;
  }

  async removeFiles(mediaIds: string[]): Promise<void> {
    await Promise.all(mediaIds.map(id => this.deps.storage.remove(id).catch(() => {})));
  }

  /** Housekeeping: uploads never posted (after a day) and folders nothing refers to any more. */
  async sweep(now = (this.deps.now ?? Date.now)()): Promise<number> {
    const abandoned = this.repo.deleteAbandonedMedia(now - 24 * HOUR_MS);
    await this.removeFiles(abandoned);
    return abandoned.length + await this.deps.storage.sweep(this.repo.mediaIds(), HOUR_MS, now);
  }
}
