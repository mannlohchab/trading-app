// Media rules: which files are accepted (decided from the file's first bytes, never from the
// declared type or name) and which HLS renditions a video gets. Plain TypeScript, no I/O.

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export const IMAGE_EXTENSION: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

const at = (bytes: Uint8Array, offset: number, ...values: number[]) => values.every((v, i) => bytes[offset + i] === v);

export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (bytes.length >= 3 && at(bytes, 0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 8 && at(bytes, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 12 && at(bytes, 0, 0x52, 0x49, 0x46, 0x46) && at(bytes, 8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (bytes.length >= 6 && (at(bytes, 0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(bytes, 0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return 'image/gif';
  return null;
}

/**
 * The pixel size an image file declares, read from its header bytes without decoding the picture
 * (decoding is what costs memory, so the size has to be known first). Null when the header is not
 * one this reader understands, which for an accepted type means a damaged file.
 */
export function imageDimensions(bytes: Uint8Array, type: ImageType): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (type === 'image/png') {
    // Signature (8), chunk length (4), "IHDR" (4), then width and height.
    if (bytes.length < 24 || !at(bytes, 12, 0x49, 0x48, 0x44, 0x52)) return null;
    return size(view.getUint32(16), view.getUint32(20));
  }
  if (type === 'image/gif') {
    return bytes.length < 10 ? null : size(view.getUint16(6, true), view.getUint16(8, true));
  }
  if (type === 'image/webp') {
    if (bytes.length < 30) return null;
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    const uint24 = (offset: number) => bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
    if (chunk === 'VP8X') return size(uint24(24) + 1, uint24(27) + 1);
    if (chunk === 'VP8 ') return at(bytes, 23, 0x9d, 0x01, 0x2a) ? size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff) : null;
    if (chunk === 'VP8L') {
      if (bytes[20] !== 0x2f) return null;
      const bits = view.getUint32(21, true);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    return null;
  }
  // JPEG: walk the segments to the frame header (SOF), which follows any EXIF and colour profiles.
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) return size(view.getUint16(offset + 7), view.getUint16(offset + 5));
    // Past the headers (image data, or the end) with no frame header seen.
    if (marker === 0xda || marker === 0xd9) return null;
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

/**
 * The ffmpeg demuxer for a video file: MP4/MOV (an `ftyp` box) or WebM/Matroska (EBML header).
 * ffmpeg is told to use exactly this demuxer, so a playlist or script renamed to .mp4 is never
 * interpreted (those formats can make ffmpeg read other files).
 */
export type VideoContainer = 'mov' | 'matroska';

export function sniffVideoContainer(bytes: Uint8Array): VideoContainer | null {
  if (bytes.length >= 12 && at(bytes, 4, 0x66, 0x74, 0x79, 0x70)) {
    // HEIC/AVIF stills also start with ftyp; they are images this service does not accept.
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    return /^(heic|heix|hevc|heim|heis|mif1|msf1|avif|avis)$/.test(brand) ? null : 'mov';
  }
  if (bytes.length >= 4 && at(bytes, 0, 0x1a, 0x45, 0xdf, 0xa3)) return 'matroska';
  return null;
}

export type ImageCheck = { ok: true; contentType: ImageType; bytes: Uint8Array } | { ok: false; message: string };

/** A base64 data URL (`data:image/png;base64,...`) of a JPEG, PNG, WebP or GIF, as older app builds send. SVG is refused. */
export function decodeImageDataUrl(input: string, maxBytes: number): ImageCheck {
  const megabytes = `${Math.round((maxBytes / 1024 / 1024) * 10) / 10} MB`;
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(input.trim());
  if (!match) return { ok: false, message: 'Attach a JPEG, PNG, WebP or GIF image.' };
  const base64 = match[1]!;
  if (Math.floor((base64.length * 3) / 4) > maxBytes + 2) return { ok: false, message: `Images must be under ${megabytes}.` };
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (!bytes.length) return { ok: false, message: 'The image is empty.' };
  if (bytes.length > maxBytes) return { ok: false, message: `Images must be under ${megabytes}.` };
  const contentType = sniffImageType(bytes);
  if (!contentType) return { ok: false, message: 'Attach a JPEG, PNG, WebP or GIF image.' };
  return { ok: true, contentType, bytes };
}

// --- Video renditions -------------------------------------------------------------------------

export type Rendition = {
  /** Folder name inside the video's directory: v0 is the smallest. */
  name: string;
  width: number;
  height: number;
  videoKbps: number;
  audioKbps: number;
};

/** Short side in pixels → target bitrates. */
const LADDER = [
  { short: 360, videoKbps: 800, audioKbps: 96 },
  { short: 480, videoKbps: 1400, audioKbps: 128 },
  { short: 720, videoKbps: 2800, audioKbps: 128 },
  { short: 1080, videoKbps: 5000, audioKbps: 160 },
] as const;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * At most two renditions, so one upload costs two encodes: the best the source allows (capped at
 * `maxShort`) and a 360p one for slow connections. A source smaller than 360p is encoded once at
 * its own size. Sizes follow the short side, so portrait video keeps its shape.
 */
export function selectRenditions(source: { width: number; height: number }, maxShort: number): Rendition[] {
  const short = Math.min(source.width, source.height);
  const scaled = (target: number) => {
    const factor = target / short;
    return { width: even(source.width * factor), height: even(source.height * factor) };
  };
  const rungs = LADDER.filter(r => r.short <= short && r.short <= maxShort);
  if (!rungs.length) {
    // Bitrate in proportion to the pixel count of 360p (640×360 at 800 kbps), with a floor.
    const pixels = source.width * source.height;
    return [{ name: 'v0', ...scaled(short), videoKbps: Math.max(200, Math.round((pixels / (640 * 360)) * 800)), audioKbps: 96 }];
  }
  const top = rungs.at(-1)!;
  const low = rungs[0]!;
  const picked = top === low ? [low] : [low, top];
  return picked.map((r, i) => ({ name: `v${i}`, ...scaled(r.short), videoKbps: r.videoKbps, audioKbps: r.audioKbps }));
}

/** RFC 6381 codec string for H.264, e.g. profile 77 (Main), level 31 → "avc1.4d401f". */
export function avcCodecString(profileIdc: number, level: number): string {
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `avc1.${hex(profileIdc)}40${hex(level)}`;
}

/** The master playlist that lists every rendition, smallest first. */
export function masterPlaylist(renditions: (Rendition & { hasAudio: boolean; videoCodec?: string | null })[]): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const r of renditions) {
    // Peak rate the encoder is held to (maxrate is 1.07× the target) plus audio and container overhead.
    const bandwidth = Math.round((r.videoKbps * 1.07 + (r.hasAudio ? r.audioKbps : 0)) * 1000 * 1.1);
    const codecs = r.videoCodec ? `,CODECS="${[r.videoCodec, ...(r.hasAudio ? ['mp4a.40.2'] : [])].join(',')}"` : '';
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${r.width}x${r.height}${codecs}`, `${r.name}/index.m3u8`);
  }
  return lines.join('\n') + '\n';
}

/** Files of a stored media item that may be requested. Anything else is a 404. */
export const SERVABLE_FILE = /^(image\.(jpg|png|webp|gif)|poster\.jpg|master\.m3u8|v[0-9]\/index\.m3u8|v[0-9]\/seg_[0-9]{3,6}\.ts)$/;

export function contentTypeOf(file: string): string {
  if (file.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (file.endsWith('.ts')) return 'video/mp2t';
  if (file.endsWith('.jpg')) return 'image/jpeg';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.webp')) return 'image/webp';
  if (file.endsWith('.gif')) return 'image/gif';
  return 'application/octet-stream';
}
