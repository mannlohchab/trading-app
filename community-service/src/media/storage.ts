// Where files live on disk:
//   <dataDir>/community.sqlite        the database
//   <dataDir>/tmp/<random>            uploads while they are being received and checked
//   <dataDir>/media/<mediaId>/...     image.jpg, or master.m3u8 + poster.jpg + v0/ v1/ segments
import { mkdirSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isUuid } from '../domain/rules';

export class MediaStorage {
  readonly tmpDir: string;
  readonly mediaDir: string;

  constructor(readonly dataDir: string) {
    this.tmpDir = join(dataDir, 'tmp');
    this.mediaDir = join(dataDir, 'media');
    mkdirSync(this.tmpDir, { recursive: true });
    mkdirSync(this.mediaDir, { recursive: true });
  }

  get databasePath() { return join(this.dataDir, 'community.sqlite'); }

  /** Directory of one media item. The id is checked, so it can never point outside the media folder. */
  dir(mediaId: string): string {
    if (!isUuid(mediaId)) throw new Error('Invalid media id');
    return join(this.mediaDir, mediaId.toLowerCase());
  }

  tmpFile(): string {
    return join(this.tmpDir, crypto.randomUUID());
  }

  async remove(mediaId: string): Promise<void> {
    await rm(this.dir(mediaId), { recursive: true, force: true });
  }

  /**
   * Deletes media folders that no database row refers to (their post or account was deleted) and
   * upload leftovers, both only once older than `minAgeMs`, so files of an upload in progress are
   * never touched. Returns how many entries were removed.
   */
  async sweep(knownIds: Set<string>, minAgeMs: number, now = Date.now()): Promise<number> {
    let removed = 0;
    const old = async (path: string) => now - (await stat(path)).mtimeMs > minAgeMs;
    for (const name of await readdir(this.mediaDir)) {
      const path = join(this.mediaDir, name);
      if (knownIds.has(name) || !(await old(path).catch(() => false))) continue;
      await rm(path, { recursive: true, force: true });
      removed++;
    }
    for (const name of await readdir(this.tmpDir)) {
      const path = join(this.tmpDir, name);
      if (!(await old(path).catch(() => false))) continue;
      await rm(path, { force: true });
      removed++;
    }
    return removed;
  }
}
