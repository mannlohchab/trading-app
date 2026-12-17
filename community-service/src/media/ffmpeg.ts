// ffprobe and ffmpeg, run as child processes. Uploaded files are untrusted, so every invocation
// names the demuxer (from the file's first bytes) and allows only the `file` protocol: ffmpeg
// never guesses a playlist format or follows a reference to another file or a URL.
import { spawn } from 'node:child_process';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { avcCodecString, type Rendition, type VideoContainer } from '../domain/media';

export type FfmpegPaths = { ffmpegPath: string; ffprobePath: string };

export class FfmpegError extends Error {
  constructor(message: string, readonly stderr = '') {
    super(message);
    this.name = 'FfmpegError';
  }
}

type RunOptions = { timeoutMs: number; signal?: AbortSignal; onStdoutLine?: (line: string) => void };

/** Runs a command to completion. Rejects on a non-zero exit, a timeout or an abort (the process is killed). */
function run(command: string, args: string[], options: RunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let pendingLine = '';
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };
    const kill = () => { child.kill('SIGKILL'); };
    const timer = setTimeout(() => { kill(); finish(new FfmpegError(`${command} timed out`, stderr)); }, options.timeoutMs);
    const onAbort = () => { kill(); finish(new FfmpegError(`${command} was cancelled`, stderr)); };
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (!options.onStdoutLine) {
        if (stdout.length < 4_000_000) stdout += chunk;
        return;
      }
      const lines = (pendingLine + chunk).split('\n');
      pendingLine = lines.pop() ?? '';
      for (const line of lines) options.onStdoutLine(line);
    });
    // ffmpeg can be very chatty about a broken file; keep the end, which names the actual failure.
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8000); });
    child.on('error', error => finish(new FfmpegError(`${command} could not be started: ${error.message}`)));
    child.on('close', code => finish(code === 0 ? null : new FfmpegError(`${command} exited with code ${code}`, stderr)));
  });
}

/** Whether ffmpeg and ffprobe can be run at all. */
export async function ffmpegAvailable(paths: FfmpegPaths): Promise<boolean> {
  try {
    await run(paths.ffmpegPath, ['-version'], { timeoutMs: 10_000 });
    await run(paths.ffprobePath, ['-version'], { timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export type Probe = {
  durationSeconds: number;
  /** Display size, after applying the rotation the phone recorded. */
  video: { codec: string; width: number; height: number } | null;
  hasAudio: boolean;
};

type ProbeJson = {
  format?: { duration?: string };
  streams?: {
    codec_type?: string; codec_name?: string; width?: number; height?: number; duration?: string; profile?: string; level?: number;
    disposition?: { attached_pic?: number };
    side_data_list?: { rotation?: number }[];
    tags?: { rotate?: string };
  }[];
};

async function probeJson(paths: FfmpegPaths, file: string, format: string): Promise<ProbeJson> {
  const { stdout } = await run(paths.ffprobePath, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', format, '-print_format', 'json', '-show_format', '-show_streams', '-i', file,
  ], { timeoutMs: 30_000 });
  return JSON.parse(stdout) as ProbeJson;
}

/** Reads a video's duration, display size and whether it has sound. Throws FfmpegError when the file is not readable as `format`. */
export async function probeVideo(paths: FfmpegPaths, file: string, format: VideoContainer): Promise<Probe> {
  const json = await probeJson(paths, file, format);
  const streams = json.streams ?? [];
  // Cover art in an audio file is a "video" stream too; it is not a video.
  const video = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  let duration = Number(json.format?.duration ?? video?.duration ?? 0);
  // Recordings made in a browser (MediaRecorder, screen capture) are WebM files with no duration in
  // the header. The time of the last video packet is the duration then.
  if (video && !(Number.isFinite(duration) && duration > 0)) duration = await lastPacketSeconds(paths, file, format);
  let size: Probe['video'] = null;
  if (video?.width && video.height) {
    const rotation = Math.abs(Number(video.side_data_list?.find(s => s.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0)) % 180;
    const sideways = rotation === 90;
    size = { codec: video.codec_name ?? 'unknown', width: sideways ? video.height : video.width, height: sideways ? video.width : video.height };
  }
  return { durationSeconds: Number.isFinite(duration) ? duration : 0, video: size, hasAudio: streams.some(s => s.codec_type === 'audio') };
}

/** When the last video packet is shown, in seconds; 0 when it cannot be read. Reads the whole file's index, not its pictures. */
async function lastPacketSeconds(paths: FfmpegPaths, file: string, format: string): Promise<number> {
  try {
    const { stdout } = await run(paths.ffprobePath, [
      '-v', 'error', '-protocol_whitelist', 'file', '-f', format, '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', '-i', file,
    ], { timeoutMs: 60_000 });
    let end = 0;
    for (const line of stdout.split('\n')) {
      const [pts, length] = line.split(',').map(Number);
      if (Number.isFinite(pts)) end = Math.max(end, pts! + (Number.isFinite(length) ? length! : 0));
    }
    return end;
  } catch {
    return 0;
  }
}

/** Pixel size of an image file. Null when ffprobe cannot read it. */
export async function probeImage(paths: FfmpegPaths, file: string, format: string): Promise<{ width: number; height: number } | null> {
  try {
    const stream = (await probeJson(paths, file, format)).streams?.find(s => s.width && s.height);
    return stream ? { width: stream.width!, height: stream.height! } : null;
  } catch {
    return null;
  }
}

/**
 * Re-encodes a JPEG, PNG or WebP without its metadata (phone photos carry GPS coordinates), turned
 * the way the camera held it, and no larger than `maxSide` on its long side.
 */
export async function sanitizeImage(paths: FfmpegPaths, input: string, inputFormat: string, output: string, maxSide: number): Promise<void> {
  const quality = output.endsWith('.jpg') ? ['-q:v', '3'] : output.endsWith('.webp') ? ['-quality', '88'] : [];
  await run(paths.ffmpegPath, [
    '-hide_banner', '-nostdin', '-y', '-v', 'error', '-protocol_whitelist', 'file', '-f', inputFormat, '-i', input,
    '-map_metadata', '-1', '-frames:v', '1', '-update', '1',
    '-vf', `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`,
    ...quality, output,
  ], { timeoutMs: 60_000 });
}

/** One frame of the video as a JPEG, for the player to show before it starts. */
export async function extractPoster(paths: FfmpegPaths, input: string, format: VideoContainer, output: string, atSeconds: number, size: { width: number; height: number }): Promise<void> {
  await run(paths.ffmpegPath, [
    '-hide_banner', '-nostdin', '-y', '-v', 'error', '-protocol_whitelist', 'file', '-ss', atSeconds.toFixed(2), '-f', format, '-i', input,
    '-map', '0:v:0', '-frames:v', '1', '-update', '1', '-vf', `scale=${size.width}:${size.height}`, '-q:v', '3', output,
  ], { timeoutMs: 60_000 });
}

/** Seconds between keyframes and per HLS segment. Every rendition cuts at the same times, so a player can switch between them at any segment. */
export const SEGMENT_SECONDS = 4;

/**
 * Encodes one rendition to H.264/AAC and cuts it into HLS segments:
 * `<directory>/<name>/index.m3u8` plus `seg_000.ts`, `seg_001.ts`, …
 */
export async function encodeRendition(paths: FfmpegPaths, input: {
  source: string; format: VideoContainer; directory: string; rendition: Rendition; hasAudio: boolean; durationSeconds: number; maxSeconds: number;
  timeoutMs: number; signal?: AbortSignal; onProgress?: (fraction: number) => void;
}): Promise<{ videoCodec: string | null }> {
  const { rendition: r } = input;
  const out = join(input.directory, r.name);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const total = Math.min(input.durationSeconds, input.maxSeconds) || 1;

  await run(paths.ffmpegPath, [
    '-hide_banner', '-nostdin', '-y', '-v', 'error', '-progress', 'pipe:1', '-nostats',
    '-protocol_whitelist', 'file', '-f', input.format, '-i', input.source,
    '-map', '0:v:0', ...(input.hasAudio ? ['-map', '0:a:0'] : []), '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-t', String(input.maxSeconds),
    '-vf', `scale=${r.width}:${r.height},format=yuv420p`, '-fpsmax', '60',
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'main', '-crf', '23',
    '-maxrate', `${Math.round(r.videoKbps * 1.07)}k`, '-bufsize', `${r.videoKbps * 2}k`,
    '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`, '-sc_threshold', '0',
    ...(input.hasAudio ? ['-c:a', 'aac', '-b:a', `${r.audioKbps}k`, '-ac', '2', '-ar', '48000'] : []),
    '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments',
    '-hls_segment_type', 'mpegts', '-hls_segment_filename', join(out, 'seg_%03d.ts'), join(out, 'index.m3u8'),
  ], {
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    onStdoutLine: line => {
      const match = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (match) input.onProgress?.(Math.min(1, Number(match[1]) / 1_000_000 / total));
    },
  });

  // The exact H.264 profile and level, for the master playlist's CODECS attribute.
  try {
    const first = (await readdir(out)).filter(f => f.endsWith('.ts')).sort()[0];
    if (!first) throw new FfmpegError('ffmpeg wrote no segments');
    const stream = (await probeJson(paths, join(out, first), 'mpegts')).streams?.find(s => s.codec_type === 'video');
    const profileIdc = { 'Constrained Baseline': 66, Baseline: 66, Main: 77, High: 100 }[stream?.profile ?? ''];
    return { videoCodec: profileIdc && stream?.level ? avcCodecString(profileIdc, stream.level) : null };
  } catch (error) {
    if (error instanceof FfmpegError && error.message === 'ffmpeg wrote no segments') throw error;
    return { videoCodec: null };
  }
}

export async function directorySize(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    total += entry.isDirectory() ? await directorySize(path) : (await stat(path)).size;
  }
  return total;
}
