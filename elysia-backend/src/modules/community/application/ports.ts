// Ports of the community gateway. The community itself (posts, threads, media) lives in the
// Express community service; this API authenticates the user and forwards to it.

/** What the community service is told about the signed-in user, for the author line of their posts. */
export type AuthorProfile = {
  username: string | null;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  avatar: string | null;
};

export interface AuthorProfiles {
  find(userId: string): Promise<AuthorProfile | null>;
}

export interface InstrumentResolver {
  /** The active instrument a user's symbol refers to, searching every exchange when none is given. */
  resolve(symbol: string, exchange?: string): Promise<{ exchange: string; symbol: string } | null>;
}

export interface Clock {
  now(): Date;
}

/** Address of the community service and the secret both sides share. */
export type CommunityUpstream = { url: string; secret: string };
