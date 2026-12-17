import { describe, expect, test } from 'bun:test';
import { avcCodecString, contentTypeOf, decodeImageDataUrl, masterPlaylist, selectRenditions, SERVABLE_FILE, sniffImageType, sniffVideoContainer } from '../src/domain/media';
import { checkBody, cleanText, decodeCursor, displayName, encodeCursor, normalizeTicker, parseReportReason, safeImageUrl } from '../src/domain/rules';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const bytes = (...values: number[]) => new Uint8Array([...values, ...new Array(32).fill(0)]);

describe('text', () => {
  test('clean-up normalizes line endings, strips control and direction characters, collapses blank runs', () => {
    expect(cleanText('  a\r\nb \n\n\n\nc\u0000‮​  ')).toBe('a\nb\n\nc');
  });

  test('a body is measured in code points and may be empty only with media', () => {
    expect(checkBody('   ', 10, 'Post')).toEqual({ ok: false, message: "Post can't be empty." });
    expect(checkBody('   ', 10, 'Post', true)).toEqual({ ok: true, text: '' });
    expect(checkBody('😀'.repeat(10), 10, 'Reply').ok).toBe(true);
    expect(checkBody('x'.repeat(11), 10, 'Reply')).toEqual({ ok: false, message: 'Reply must be at most 10 characters.' });
  });

  test('tickers in any spelling', () => {
    expect(normalizeTicker('btc/usdt')).toBe('BTCUSDT');
    expect(normalizeTicker(' eur-usd ')).toBe('EURUSD');
    expect(normalizeTicker('$')).toBeNull();
  });

  test('report reasons accept codes and app labels; anything else is OTHER with the text kept', () => {
    expect(parseReportReason('spam')).toEqual({ reason: 'SPAM', details: null });
    expect(parseReportReason('Misleading content')).toEqual({ reason: 'MISLEADING', details: null });
    expect(parseReportReason('pump group')).toEqual({ reason: 'OTHER', details: 'pump group' });
  });

  test('display names fall back from profile name to account name to username', () => {
    expect(displayName({ firstName: 'Asha', lastName: 'Rao', name: 'x' })).toBe('Asha Rao');
    expect(displayName({ name: ' Ravi ' })).toBe('Ravi');
    expect(displayName({ username: 'neo' })).toBe('neo');
    expect(displayName({})).toBe('Trader');
  });

  test('avatars are web links or a path on the app origin, nothing else', () => {
    expect(safeImageUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(safeImageUrl('/brand/tradinggurukul-logo.png')).toBe('/brand/tradinggurukul-logo.png');
    expect(safeImageUrl('//evil.example/a.png')).toBeNull();
    expect(safeImageUrl('javascript:alert(1)')).toBeNull();
    expect(safeImageUrl('data:image/png;base64,AAAA')).toBeNull();
  });

  test('cursors round-trip and reject anything malformed', () => {
    const cursor = { at: 1797325200123, id: 'aaaaaaaa-0000-4000-8000-000000000001' };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor('nonsense')).toBeNull();
    expect(decodeCursor(Buffer.from('12.not-a-uuid').toString('base64url'))).toBeNull();
  });
});

describe('media types', () => {
  test('images are recognized by their first bytes', () => {
    expect(sniffImageType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffImageType(new Uint8Array(Buffer.from(PNG, 'base64')))).toBe('image/png');
    expect(sniffImageType(new Uint8Array(Buffer.from('GIF89a......')))).toBe('image/gif');
    expect(sniffImageType(new Uint8Array(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')))).toBe('image/webp');
    expect(sniffImageType(new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')))).toBeNull();
  });

  test('videos are MP4/MOV or WebM/Matroska; playlists and HEIC stills are not videos', () => {
    expect(sniffVideoContainer(new Uint8Array(Buffer.from('\0\0\0\x20ftypisom\0\0\x02\0', 'latin1')))).toBe('mov');
    expect(sniffVideoContainer(new Uint8Array(Buffer.from('\0\0\0\x14ftypqt  ', 'latin1')))).toBe('mov');
    expect(sniffVideoContainer(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe('matroska');
    expect(sniffVideoContainer(new Uint8Array(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1')))).toBeNull();
    expect(sniffVideoContainer(new Uint8Array(Buffer.from('#EXTM3U\n#EXTINF:1,\n/etc/passwd\n')))).toBeNull();
  });

  test('legacy data URLs: size limit, real type, no SVG', () => {
    expect(decodeImageDataUrl(`data:image/png;base64,${PNG}`, 1000)).toMatchObject({ ok: true, contentType: 'image/png' });
    // Declared as JPEG, really a PNG: the bytes decide.
    expect(decodeImageDataUrl(`data:image/jpeg;base64,${PNG}`, 1000)).toMatchObject({ ok: true, contentType: 'image/png' });
    expect(decodeImageDataUrl(`data:image/png;base64,${PNG}`, 10)).toMatchObject({ ok: false });
    expect(decodeImageDataUrl(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`, 1000).ok).toBe(false);
    expect(decodeImageDataUrl('https://example.com/a.png', 1000).ok).toBe(false);
  });
});

describe('video renditions', () => {
  const sizes = (r: ReturnType<typeof selectRenditions>) => r.map(x => `${x.name}:${x.width}x${x.height}`);

  test('a 1080p source gets 360p and the configured maximum', () => {
    expect(sizes(selectRenditions({ width: 1920, height: 1080 }, 720))).toEqual(['v0:640x360', 'v1:1280x720']);
    expect(sizes(selectRenditions({ width: 1920, height: 1080 }, 1080))).toEqual(['v0:640x360', 'v1:1920x1080']);
  });

  test('never upscales: a 480p source tops out at 480p, a 360p source has one rendition', () => {
    expect(sizes(selectRenditions({ width: 854, height: 480 }, 720))).toEqual(['v0:640x360', 'v1:854x480']);
    expect(sizes(selectRenditions({ width: 640, height: 360 }, 720))).toEqual(['v0:640x360']);
  });

  test('portrait video keeps its shape (the short side is the resolution)', () => {
    expect(sizes(selectRenditions({ width: 1080, height: 1920 }, 720))).toEqual(['v0:360x640', 'v1:720x1280']);
  });

  test('a tiny source is encoded once at its own size, with even dimensions', () => {
    const [only, ...rest] = selectRenditions({ width: 321, height: 241 }, 720);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ name: 'v0', width: 322, height: 242 });
    expect(only!.videoKbps).toBeGreaterThanOrEqual(200);
  });

  test('the master playlist lists every rendition with bandwidth, resolution and codecs', () => {
    const playlist = masterPlaylist([
      { name: 'v0', width: 640, height: 360, videoKbps: 800, audioKbps: 96, hasAudio: true, videoCodec: avcCodecString(77, 30) },
      { name: 'v1', width: 1280, height: 720, videoKbps: 2800, audioKbps: 128, hasAudio: false, videoCodec: null },
    ]);
    expect(playlist.split('\n')).toEqual([
      '#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS',
      '#EXT-X-STREAM-INF:BANDWIDTH=1047200,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"', 'v0/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=3295600,RESOLUTION=1280x720', 'v1/index.m3u8', '',
    ]);
  });

  test('only known file names can be requested', () => {
    for (const ok of ['image.jpg', 'poster.jpg', 'master.m3u8', 'v0/index.m3u8', 'v1/seg_000.ts', 'v0/seg_12345.ts']) expect(SERVABLE_FILE.test(ok)).toBe(true);
    for (const bad of ['source.mp4', '../community.sqlite', 'v0/../../x', 'v0/seg_000.ts/..', 'image.svg', 'v10/index.m3u8', '']) expect(SERVABLE_FILE.test(bad)).toBe(false);
    expect(contentTypeOf('master.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(contentTypeOf('v0/seg_000.ts')).toBe('video/mp2t');
  });
});
