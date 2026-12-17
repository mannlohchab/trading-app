// Uploads against the real pipeline: ffprobe checks, image clean-up, HLS encoding and serving.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageDimensions } from '../src/domain/media';
import { RATE_LIMITS } from '../src/domain/rules';
import { createTestService, ffmpeg, hasFfmpeg, publish, user, type TestService } from './helpers';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const png = () => new Uint8Array(Buffer.from(PNG, 'base64'));

let t: TestService;
let fixtures: string;
const asha = user('Asha Trader', 'asha');
const ravi = user('Ravi Analyst', 'ravi');
let a: ReturnType<TestService['as']>;
let r: ReturnType<TestService['as']>;
const file = (name: string) => new Uint8Array(readFileSync(join(fixtures, name)));
const someone = () => t.as(user(`Guest ${Math.random().toString(36).slice(2, 8)}`));

beforeAll(async () => {
  // A 1-minute cap keeps the "too long" fixture small.
  t = await createTestService({ env: { VIDEO_MAX_SECONDS: '60', IMAGE_MAX_MB: '1', VIDEO_MAX_MB: '5' } });
  a = t.as(asha);
  r = t.as(ravi);
  fixtures = mkdtempSync(join(tmpdir(), 'tg-fixtures-'));
  if (!hasFfmpeg) return;
  // 5 s of 640×480 test pattern with a tone: two renditions (360p and 480p), two 4-second segments each.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=24:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(fixtures, 'clip.mp4')]);
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=2', '-c:v', 'libvpx', '-b:v', '200k', '-an', join(fixtures, 'silent.webm')]);
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:size=160x120:rate=5:duration=62', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(fixtures, 'long.mp4')]);
  ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', join(fixtures, 'audio-only.m4a')]);
  // What a browser's MediaRecorder writes: a WebM with no duration in its header.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=3', '-c:v', 'libvpx', '-b:v', '200k', '-an', '-live', '1', '-f', 'webm', join(fixtures, 'recorded.webm')]);
  // A few kilobytes on disk, a canvas far too large to decode safely.
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:size=13000x200:rate=1:duration=1', '-frames:v', '1', '-update', '1', join(fixtures, 'huge.png')]);
  // A photo wider than the 2048 px the service keeps, with the metadata a phone adds: an EXIF block
  // (APP1) and a comment, spliced in right after the JPEG start marker.
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=3000x1500:rate=1:duration=1', '-frames:v', '1', '-update', '1', join(fixtures, 'plain.jpg')]);
  const plain = readFileSync(join(fixtures, 'plain.jpg'));
  const segment = (marker: number, payload: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
  const exif = Buffer.concat([Buffer.from('Exif\0\0II*\0\x08\0\0\0\0\0\0\0\0\0', 'latin1'), Buffer.from('GPS 12.9716N 77.5946E secret-location')]);
  writeFileSync(join(fixtures, 'photo.jpg'), Buffer.concat([plain.subarray(0, 2), segment(0xe1, exif), segment(0xfe, Buffer.from('shot at secret-location')), plain.subarray(2)]));
});
afterAll(async () => {
  await t.close();
  rmSync(fixtures, { recursive: true, force: true });
});

const fetchMedia = (url: string, headers?: Record<string, string>) => t.request('GET', t.mediaPath(url), { headers, raw: true });

describe('images', () => {
  test('an upload becomes a ready media item with a public link, then part of a post', async () => {
    const uploaded = await a.upload(png(), 'chart.png', 'image/png');
    expect(uploaded.status).toBe(201);
    const media = uploaded.body.media;
    expect(media).toMatchObject({ kind: 'image', status: 'ready', posterUrl: null, durationSeconds: null, error: null });
    expect(media.url).toBe(`http://api.test/api/v1/community-media/${media.id}/image.png`);

    const post = await publish(a, { content: 'Chart attached', mediaIds: [media.id] });
    expect(post.media).toEqual([media]);
    expect(post.imageUrl).toBe(media.url);

    const served = await fetchMedia(media.url);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(served.headers.get('access-control-allow-origin')).toBe('*');
    expect(served.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(served.body.slice(0, 8)).toEqual(png().slice(0, 8));

    // The same upload cannot be attached twice, and never by someone else.
    expect((await a.post('/posts', { content: 'again', mediaIds: [media.id] })).body.fields.mediaIds).toContain('missing');
    const mine = (await a.upload(png(), 'a.png')).body.media;
    expect((await r.post('/posts', { content: 'stolen', mediaIds: [mine.id] })).body.fields.mediaIds).toContain('missing');
    expect((await r.get(`/media/${mine.id}`)).status).toBe(404);
    expect((await a.get(`/media/${mine.id}`)).body.media).toMatchObject({ id: mine.id, status: 'ready' });
  });

  test('a post can be media only, with up to four attachments in order', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await a.upload(png(), `${i}.png`)).body.media.id);
    expect((await a.post('/posts', { mediaIds: ids })).body.fields.mediaIds).toContain('up to 4');
    const post = await publish(a, { content: '', mediaIds: ids.slice(0, 4) });
    expect(post.content).toBe('');
    expect(post.media.map((m: any) => m.id)).toEqual(ids.slice(0, 4));
    expect((await r.get(`/feed?author=${asha.id}&kind=media`)).body.posts.map((p: any) => p.id)).toContain(post.id);
  });

  test('media links use the public origin the gateway names, or the configured one', async () => {
    const viaOther = t.as(asha, 'https://tradinggurukul.example');
    const uploaded = (await viaOther.upload(png(), 'x.png')).body.media;
    expect(uploaded.url).toStartWith('https://tradinggurukul.example/api/v1/community-media/');
    expect((await t.as(asha, null).get(`/media/${uploaded.id}`)).body.media.url).toStartWith('http://api.test/api/v1/community-media/');
    // A header that is not a plain origin is ignored.
    expect((await t.as(asha, 'https://evil.example/path?x=').get(`/media/${uploaded.id}`)).body.media.url).toStartWith('http://api.test/');
  });

  test('what a file is comes from its bytes: SVG, scripts and renamed files are refused', async () => {
    const svg = await a.upload(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.png', 'image/png');
    expect([svg.status, svg.body.fields.file]).toEqual([400, 'Attach a JPEG, PNG, WebP or GIF image, or an MP4, MOV or WebM video.']);
    expect((await a.upload(new TextEncoder().encode('#!/bin/sh\necho hi'), 'video.mp4', 'video/mp4')).status).toBe(400);
    expect((await a.upload(new Uint8Array(0), 'empty.png')).body.fields.file).toBe('The file is empty.');
  });

  test('size limits: 413 for an image over the image limit and for anything over the request limit', async () => {
    const bigPng = new Uint8Array(1024 * 1024 + 4096);
    bigPng.set(png());
    const tooBig = await a.upload(bigPng, 'big.png');
    expect([tooBig.status, tooBig.body.code, tooBig.body.error]).toEqual([413, 'PAYLOAD_TOO_LARGE', 'Images must be under 1 MB.']);
    const huge = await a.upload(new Uint8Array(5 * 1024 * 1024 + 4096), 'huge.bin');
    expect([huge.status, huge.body.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    // Nothing is left behind in the upload folder.
    expect(readdirSync(t.storage.tmpDir)).toEqual([]);
  });

  test('a request without a file, or not a form at all, is a validation error', async () => {
    const empty = await t.request('POST', '/v1/media', { headers: { 'x-internal-secret': 'test-secret-test-secret-test-secret', 'x-user-id': asha.id }, form: new FormData() });
    expect([empty.status, empty.body.fields.file]).toEqual([400, 'Attach a file in the "file" field.']);
    const wrongField = new FormData();
    wrongField.append('picture', new Blob([png()]), 'a.png');
    const wrong = await t.request('POST', '/v1/media', { headers: { 'x-internal-secret': 'test-secret-test-secret-test-secret', 'x-user-id': asha.id }, form: wrongField });
    expect(wrong.status).toBe(400);
    expect((await a.post('/media', { file: 'nope' })).status).toBe(400);
  });

  test('older app builds send one image as a data URL inside the post', async () => {
    const post = await publish(r, { content: 'Legacy chart', imageUrl: `data:image/png;base64,${PNG}` });
    expect(post.media).toHaveLength(1);
    expect(post.imageUrl).toMatch(/^http:\/\/api\.test\/api\/v1\/community-media\/[0-9a-f-]{36}\/image\.png$/);
    expect((await fetchMedia(post.imageUrl)).status).toBe(200);
    const svg = await r.post('/posts', { content: 'x', image: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` });
    expect([svg.status, svg.body.fields.image]).toEqual([400, 'Attach a JPEG, PNG, WebP or GIF image.']);
    // A refused post leaves no stored image behind.
    const before = readdirSync(t.storage.mediaDir).length;
    await r.post('/posts', { content: 'hi', symbol: 'NOPEUSDT', image: `data:image/png;base64,${PNG}` });
    expect(readdirSync(t.storage.mediaDir).length).toBe(before);
  });

  test.skipIf(!hasFfmpeg)('photos are stored without their metadata and no larger than 2048 px', async () => {
    const original = file('photo.jpg');
    expect(Buffer.from(original).includes('secret-location')).toBe(true);
    const media = (await a.upload(original, 'IMG_0001.JPG', 'image/jpeg')).body.media;
    expect(media).toMatchObject({ kind: 'image', status: 'ready', width: 2048, height: 1024 });
    const served = await fetchMedia(media.url);
    expect(served.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(served.body).includes('secret-location')).toBe(false);
    expect(Buffer.from(served.body).includes('GPS')).toBe(false);
  });

  test('an upload that is never posted can be discarded, by its owner only', async () => {
    const media = (await a.upload(png(), 'draft.png')).body.media;
    expect((await r.delete(`/media/${media.id}`)).status).toBe(404);
    expect((await a.delete(`/media/${media.id}`)).status).toBe(204);
    expect((await fetchMedia(media.url)).status).toBe(404);
    expect(existsSync(t.storage.dir(media.id))).toBe(false);
    expect((await a.delete(`/media/${media.id}`)).status).toBe(404);
  });

  test('deleting a post deletes its files; a hidden post stops serving them', async () => {
    const media = (await a.upload(png(), 'gone.png')).body.media;
    const post = await publish(a, { content: 'temporary', mediaIds: [media.id] });
    // Media under a reply goes with the thread too.
    const replyMedia = (await r.upload(png(), 'reply.png')).body.media;
    await publish(r, { content: 'reply with a chart', parentId: post.id, mediaIds: [replyMedia.id] });
    expect((await a.delete(`/posts/${post.id}`)).status).toBe(204);
    for (const m of [media, replyMedia]) {
      expect((await fetchMedia(m.url)).status).toBe(404);
      expect(existsSync(t.storage.dir(m.id))).toBe(false);
    }

    const author = someone();
    const shown = (await author.upload(png(), 'spam.png')).body.media;
    const spam = await publish(author, { content: 'spam with a picture', mediaIds: [shown.id] });
    expect((await fetchMedia(shown.url)).status).toBe(200);
    for (let i = 0; i < 5; i++) await someone().post(`/posts/${spam.id}/report`, { reason: 'spam' });
    expect((await fetchMedia(shown.url)).status).toBe(404);
  });

  test('only a media item’s own files can be requested', async () => {
    const media = (await a.upload(png(), 'safe.png')).body.media;
    const base = t.mediaPath(media.url).replace('/image.png', '');
    for (const path of ['/master.m3u8', '/poster.jpg', '/image.jpg', '/source.mp4', '/..%2F..%2Fcommunity.sqlite', '/%2e%2e/%2e%2e/community.sqlite', '/v0/seg_000.ts']) {
      expect((await t.request('GET', base + path)).status).toBe(404);
    }
    expect((await t.request('GET', '/media/not-a-uuid/image.png')).status).toBe(404);
    expect((await t.request('GET', '/media/../community.sqlite')).status).toBe(404);
  });

  test('housekeeping removes uploads nobody posted and folders nothing refers to', async () => {
    const kept = (await a.upload(png(), 'kept.png')).body.media;
    await publish(a, { content: 'kept', mediaIds: [kept.id] });
    const abandoned = (await a.upload(png(), 'abandoned.png')).body.media;
    const orphan = join(t.storage.mediaDir, '99999999-9999-4999-8999-999999999999');
    mkdirSync(orphan);
    writeFileSync(join(orphan, 'image.png'), png());
    const leftover = join(t.storage.tmpDir, 'leftover');
    writeFileSync(leftover, 'partial upload');

    // Nothing is old enough yet.
    expect(await t.media.sweep()).toBe(0);
    t.clock.advance(25 * 3_600_000);
    const past = new Date(Date.now() - 2 * 3_600_000);
    for (const path of [orphan, leftover]) utimesSync(path, past, past);
    expect(await t.media.sweep(Date.now() + 25 * 3_600_000)).toBeGreaterThanOrEqual(3);
    expect(existsSync(t.storage.dir(abandoned.id))).toBe(false);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(leftover)).toBe(false);
    expect((await fetchMedia(kept.url)).status).toBe(200);
  });
});

describe.skipIf(!hasFfmpeg)('image size from the header', () => {
  test('PNG, JPEG (with EXIF in front), GIF and both kinds of WebP, as ffmpeg writes them', () => {
    const made = (name: string, args: string[]) => {
      ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=322x198:rate=1:duration=1', '-frames:v', '1', ...args, join(fixtures, name)]);
      return file(name);
    };
    expect(imageDimensions(made('d.png', ['-update', '1']), 'image/png')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(made('d.gif', []), 'image/gif')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(made('d.jpg', ['-update', '1']), 'image/jpeg')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(made('d-progressive.jpg', ['-update', '1', '-flags', '+global_header', '-huffman', 'optimal']), 'image/jpeg')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(file('photo.jpg'), 'image/jpeg')).toEqual({ width: 3000, height: 1500 });
    expect(imageDimensions(made('d-lossy.webp', ['-c:v', 'libwebp', '-lossless', '0']), 'image/webp')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(made('d-lossless.webp', ['-c:v', 'libwebp', '-lossless', '1']), 'image/webp')).toEqual({ width: 322, height: 198 });
    expect(imageDimensions(file('huge.png'), 'image/png')).toEqual({ width: 13000, height: 200 });
  });

  test('a header that is cut short or not what it claims gives no size', () => {
    expect(imageDimensions(png().slice(0, 20), 'image/png')).toBeNull();
    expect(imageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')).toBeNull();
    expect(imageDimensions(new Uint8Array(64), 'image/webp')).toBeNull();
    expect(imageDimensions(png(), 'image/png')).toEqual({ width: 1, height: 1 });
  });
});

describe.skipIf(!hasFfmpeg)('oversized pictures', () => {
  test('a small file that declares a huge canvas is refused before it is decoded', async () => {
    const huge = file('huge.png');
    expect(huge.length).toBeLessThan(200_000);
    const refused = await someone().upload(huge, 'huge.png', 'image/png');
    expect([refused.status, refused.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(JSON.stringify(refused.body.fields)).toContain('too large (13000 × 200 pixels)');
  });

  test('several images sent at once are all stored (they take turns decoding)', async () => {
    const owner = someone();
    const results = await Promise.all(Array.from({ length: 6 }, () => owner.upload(file('photo.jpg'), 'photo.jpg', 'image/jpeg')));
    expect(results.map(res => res.status)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(new Set(results.map(res => res.body.media.id)).size).toBe(6);
  }, 30_000);
});

describe.skipIf(!hasFfmpeg)('video', () => {
  /** Uploads the clip and waits for the encoder. */
  const uploadClip = async (client = a, name = 'clip.mp4') => {
    const res = await client.upload(file(name), name, 'video/mp4');
    expect(res.status).toBe(201);
    return res.body.media;
  };

  test('upload → processing → HLS with two renditions, a poster and seekable segments', async () => {
    const media = await uploadClip();
    expect(media).toMatchObject({ kind: 'video', status: 'processing', url: null, posterUrl: null, width: 640, height: 480, durationSeconds: 5 });

    // Posted while it encodes: the author sees it as pending, nobody else sees it yet.
    const post = await publish(a, { content: 'Watch the reclaim', mediaIds: [media.id], symbol: 'BTCUSDT' });
    expect(post).toMatchObject({ pending: true, imageUrl: null });
    expect((await r.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await r.get(`/feed?author=${asha.id}`)).body.posts.map((p: any) => p.id)).not.toContain(post.id);
    expect((await a.get(`/feed?author=${asha.id}`)).body.posts.map((p: any) => p.id)).toContain(post.id);

    await t.queue.idle();
    const ready = (await a.get(`/media/${media.id}`)).body.media;
    expect(ready).toMatchObject({ status: 'ready', progress: 100, width: 640, height: 480, durationSeconds: 5, error: null });
    expect(ready.url).toBe(`http://api.test/api/v1/community-media/${media.id}/master.m3u8`);
    expect(ready.posterUrl).toBe(`http://api.test/api/v1/community-media/${media.id}/poster.jpg`);

    // Now everyone sees the post.
    const seen = (await r.get(`/posts/${post.id}`)).body.post;
    expect(seen).toMatchObject({ pending: false, media: [ready] });

    const master = await fetchMedia(ready.url);
    expect(master.status).toBe(200);
    expect(master.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(master.headers.get('access-control-allow-origin')).toBe('*');
    const lines = new TextDecoder().decode(master.body).trim().split('\n');
    expect(lines.slice(0, 3)).toEqual(['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-INDEPENDENT-SEGMENTS']);
    expect(lines[3]).toMatch(/^#EXT-X-STREAM-INF:BANDWIDTH=\d+,RESOLUTION=480x360,CODECS="avc1\.4d40[0-9a-f]{2},mp4a\.40\.2"$/);
    expect(lines[4]).toBe('v0/index.m3u8');
    expect(lines[5]).toMatch(/^#EXT-X-STREAM-INF:BANDWIDTH=\d+,RESOLUTION=640x480,CODECS="avc1\.4d40[0-9a-f]{2},mp4a\.40\.2"$/);
    expect(lines[6]).toBe('v1/index.m3u8');

    // Each rendition is a finished VOD playlist cut at the same 4-second marks.
    const base = ready.url.replace('master.m3u8', '');
    for (const rendition of ['v0', 'v1']) {
      const playlist = new TextDecoder().decode((await fetchMedia(`${base}${rendition}/index.m3u8`)).body);
      expect(playlist).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
      expect(playlist).toContain('#EXT-X-ENDLIST');
      expect(playlist.match(/^seg_\d{3}\.ts$/gm)).toEqual(['seg_000.ts', 'seg_001.ts']);
      expect(playlist.match(/#EXTINF:([\d.]+)/g)!.map(x => Math.round(Number(x.slice(8))))).toEqual([4, 1]);
    }

    // Segments are MPEG-TS (sync byte 0x47 every 188 bytes) and support range requests.
    const segment = await fetchMedia(`${base}v1/seg_000.ts`);
    expect(segment.status).toBe(200);
    expect(segment.headers.get('content-type')).toBe('video/mp2t');
    expect(segment.headers.get('accept-ranges')).toBe('bytes');
    expect([segment.body[0], segment.body[188], segment.body[376]]).toEqual([0x47, 0x47, 0x47]);
    const range = await fetchMedia(`${base}v1/seg_000.ts`, { Range: 'bytes=188-375' });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe(`bytes 188-375/${segment.body.length}`);
    expect(range.body.length).toBe(188);
    expect(range.body[0]).toBe(0x47);

    const poster = await fetchMedia(ready.posterUrl);
    expect(poster.headers.get('content-type')).toBe('image/jpeg');
    expect([poster.body[0], poster.body[1], poster.body[2]]).toEqual([0xff, 0xd8, 0xff]);

    // The uploaded source is gone once encoded, and was never served.
    expect(readdirSync(t.storage.dir(media.id)).sort()).toEqual(['master.m3u8', 'poster.jpg', 'v0', 'v1']);
    expect((await t.request('GET', `/media/${media.id}/source.mp4`)).status).toBe(404);
    expect(t.logs.some(l => l.message === 'Video encoded')).toBe(true);
  }, 60_000);

  test('a WebM without sound becomes a single silent rendition at its own size', async () => {
    const media = (await r.upload(file('silent.webm'), 'screen.webm', 'video/webm')).body.media;
    expect(media).toMatchObject({ kind: 'video', status: 'processing', width: 320, height: 240 });
    await t.queue.idle();
    const ready = (await r.get(`/media/${media.id}`)).body.media;
    expect(ready.status).toBe('ready');
    const master = new TextDecoder().decode((await fetchMedia(ready.url)).body);
    expect(master.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(master).toMatch(/RESOLUTION=320x240,CODECS="avc1\.4d40[0-9a-f]{2}"\nv0\/index\.m3u8/);
  }, 60_000);

  test('one video per post', async () => {
    const guest = someone();
    const first = await uploadClip(guest, 'silent.webm');
    const second = await uploadClip(guest, 'silent.webm');
    expect((await guest.post('/posts', { content: 'two videos', mediaIds: [first.id, second.id] })).body.fields.mediaIds).toBe('A post can have one video.');
    await t.queue.idle();
  }, 60_000);

  test('files ffmpeg should never interpret are refused before any encoding', async () => {
    const tooLong = await a.upload(file('long.mp4'), 'long.mp4', 'video/mp4');
    expect([tooLong.status, tooLong.body.fields.file]).toEqual([400, 'Videos can be up to 1 minutes long.']);
    const audio = await a.upload(file('audio-only.m4a'), 'song.mp4', 'video/mp4');
    expect([audio.status, audio.body.fields.file]).toEqual([400, 'That file has no video in it.']);
    // Starts like an MP4, is not one.
    const fake = new Uint8Array(4096);
    fake.set(Buffer.from('\0\0\0\x20ftypisom', 'latin1'));
    const broken = await a.upload(fake, 'fake.mp4', 'video/mp4');
    expect([broken.status, broken.body.fields.file]).toEqual([400, 'The video could not be read. Upload an MP4, MOV or WebM file.']);
    // A playlist that points at a local file, named like a video.
    const playlist = await a.upload(new TextEncoder().encode('#EXTM3U\n#EXTINF:1,\n/etc/passwd\n'), 'clip.mp4', 'video/mp4');
    expect(playlist.status).toBe(400);
    expect(t.queue.size).toBe(0);
    expect(readdirSync(t.storage.tmpDir)).toEqual([]);
  }, 60_000);

  test('a video that fails to encode is marked failed, cleaned up, and cannot be posted', async () => {
    const media = await uploadClip(someone());
    // Break the source after it was accepted, as a disk error would.
    const dir = t.storage.dir(media.id);
    await t.queue.idle();
    const owner = someone();
    const broken = await uploadClip(owner);
    writeFileSync(join(t.storage.dir(broken.id), 'source.mp4'), 'not a video any more');
    await t.queue.idle();
    const failed = (await owner.get(`/media/${broken.id}`)).body.media;
    expect(failed).toMatchObject({ status: 'failed', url: null, error: 'This video could not be processed.' });
    expect(existsSync(t.storage.dir(broken.id))).toBe(false);
    expect((await owner.post('/posts', { content: 'x', mediaIds: [broken.id] })).body.fields.mediaIds).toContain('could not be processed');
    expect(existsSync(dir)).toBe(true);
    expect(t.logs.some(l => l.level === 'error' && l.message === 'Video encoding failed')).toBe(true);
  }, 60_000);

  test('a recording with no duration in its header (browser MediaRecorder) is accepted and measured', async () => {
    const owner = someone();
    const res = await owner.upload(file('recorded.webm'), 'recording.webm', 'video/webm');
    expect(res.status).toBe(201);
    expect(res.body.media.durationSeconds).toBeGreaterThan(2.5);
    expect(res.body.media.durationSeconds).toBeLessThan(3.5);
    await t.queue.idle();
    expect((await owner.get(`/media/${res.body.media.id}`)).body.media).toMatchObject({ status: 'ready', width: 320, height: 240 });
  }, 60_000);

  test('a post whose video failed to encode is shown without it, not kept invisible', async () => {
    const owner = someone();
    const witness = someone();
    const withText = await publish(owner, { content: 'Breakout on the 4h', mediaIds: [(await uploadClip(owner)).id] });
    const videoOnly = await publish(owner, { content: '', mediaIds: [(await uploadClip(owner)).id] });
    // While it encodes, only the author sees the post.
    t.db.query(`UPDATE media SET status = 'processing' WHERE post_id IN ($a, $b)`).run({ a: withText.id, b: videoOnly.id });
    expect((await witness.get(`/posts/${withText.id}`)).status).toBe(404);
    expect((await owner.get(`/posts/${withText.id}`)).body.post.pending).toBe(true);
    // The encoder gave up on both.
    t.db.query(`UPDATE media SET status = 'failed', error = 'This video could not be processed.', file = NULL WHERE post_id IN ($a, $b)`).run({ a: withText.id, b: videoOnly.id });

    const mine = (await owner.get(`/posts/${withText.id}`)).body.post;
    expect(mine.pending).toBe(false);
    expect(mine.media).toMatchObject([{ status: 'failed', url: null, error: 'This video could not be processed.' }]);
    const theirs = (await witness.get(`/posts/${withText.id}`)).body.post;
    expect(theirs).toMatchObject({ content: 'Breakout on the 4h', pending: false, media: [] });
    // With no words either, there is nothing to show anyone else.
    expect((await witness.get(`/posts/${videoOnly.id}`)).status).toBe(404);
    expect((await owner.get(`/posts/${videoOnly.id}`)).status).toBe(200);
    const feed = (await witness.get(`/feed?author=${owner.who.id}`)).body.posts.map((p: { id: string }) => p.id);
    expect(feed).toEqual([withText.id]);
  }, 60_000);

  test('an encode interrupted by a restart is picked up again', async () => {
    const owner = someone();
    const media = await uploadClip(owner);
    await t.queue.idle();
    // Put the row back to how a crash mid-encode leaves it: still processing, source on disk.
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(t.storage.dir(media.id), 'source.mp4')]);
    t.db.query(`UPDATE media SET status = 'processing', progress = 40, file = NULL, source_file = 'source.mp4' WHERE id = $id`).run({ id: media.id });
    expect(t.media.resume()).toBe(1);
    await t.queue.idle();
    expect((await owner.get(`/media/${media.id}`)).body.media).toMatchObject({ status: 'ready', width: 320, height: 240 });
  }, 60_000);
});

describe('upload limit', () => {
  test('uploading and discarding in a loop still runs into the hourly limit', async () => {
    const plain = await createTestService({ video: false });
    try {
      const client = plain.as(user('Looper'));
      for (let i = 0; i < RATE_LIMITS.uploadsPerHour; i++) {
        const res = await client.upload(png(), 'a.png');
        expect(res.status).toBe(201);
        expect((await client.delete(`/media/${res.body.media.id}`)).status).toBe(204);
      }
      const blocked = await client.upload(png(), 'a.png');
      expect([blocked.status, blocked.body.code]).toEqual([429, 'RATE_LIMITED']);
      // Someone else is not affected, and the window slides.
      expect((await plain.as(user('Other')).upload(png(), 'a.png')).status).toBe(201);
      plain.clock.advance(61 * 60_000);
      expect((await client.upload(png(), 'a.png')).status).toBe(201);
    } finally {
      await plain.close();
    }
  });
});

describe('without ffmpeg', () => {
  test('images still work (stored as uploaded) and videos are refused clearly', async () => {
    const plain = await createTestService({ video: false });
    try {
      const client = plain.as(user('No Ffmpeg'));
      expect((await plain.request('GET', '/health')).body.video).toBe(false);
      const image = await client.upload(png(), 'a.png');
      expect(image.body.media).toMatchObject({ kind: 'image', status: 'ready', width: null });
      const video = new Uint8Array(1024);
      video.set(Buffer.from('\0\0\0\x20ftypisom', 'latin1'));
      const refused = await client.upload(video, 'a.mp4');
      expect([refused.status, refused.body.code]).toEqual([503, 'UNAVAILABLE']);
    } finally {
      await plain.close();
    }
  });
});
