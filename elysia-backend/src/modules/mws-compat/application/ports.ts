/** A saved terminal document, as stored. `updatedAt` is a Date; the HTTP layer turns it into seconds. */
export type MwsDoc = {
  id: number;
  userId: string;
  kind: string;
  name: string;
  data: unknown;
  visibility: 'private' | 'public' | 'protected';
  version: number;
  updatedAt: Date;
};

export type MwsDocVersion = { id: number; version: number; savedAt: Date; data: unknown };
export type LibraryScript = { id: number; name: string; visibility: 'public' | 'protected'; updatedAt: Date; data: unknown; author: string };

export interface MwsDocRepository {
  list(userId: string, kind: string): Promise<MwsDoc[]>;
  get(userId: string, kind: string, id: number): Promise<MwsDoc | null>;
  create(input: { userId: string; kind: string; name: string; data: unknown; visibility: MwsDoc['visibility'] }): Promise<number>;
  /** Replaces the given fields, bumps the version and optionally archives the previous body. Returns false if not found. */
  update(userId: string, kind: string, id: number, changes: { name: string; data: unknown; visibility: MwsDoc['visibility'] }, archivePrevious: boolean): Promise<boolean>;
  delete(userId: string, kind: string, id: number): Promise<void>;
  versions(userId: string, docId: number, limit: number): Promise<MwsDocVersion[]>;
  /** Shared scripts of every user (public or protected), newest first. */
  libraryScripts(limit: number): Promise<LibraryScript[]>;
  libraryScript(id: number): Promise<LibraryScript | null>;
}
