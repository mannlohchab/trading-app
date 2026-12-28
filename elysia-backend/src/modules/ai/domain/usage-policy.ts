// Daily AI allowance per user, one for each chat mode. Pure.

/** What the user picks in the composer. Fast is Cerebras, Normal is MiMo, Lite is the free models. */
export const AI_MODES = ['fast', 'normal', 'lite'] as const;
export type AiMode = (typeof AI_MODES)[number];
export const MODE_LABEL: Record<AiMode, string> = { fast: 'Fast', normal: 'Normal', lite: 'Lite' };

/** Unknown providers count as Normal, so a new paid provider is never unlimited by accident. */
export const modeOfProvider = (provider: string): AiMode =>
  provider === 'cerebras' ? 'fast' : provider === 'openrouter' ? 'lite' : 'normal';

/** Tokens per day. Lite has no limit. */
export type UsageLimits = { fast: number; normal: number; fastByUser?: Record<string, number> };
export type UsageToday = { turns: number; inputTokens: number; outputTokens: number; byProvider: Record<string, number> };
export type ModeUsage = { used: number; limit: number | null; allowed: boolean };

/** Start of the current UTC day; the allowance resets at 00:00 UTC. */
export const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
export const nextReset = (now: Date) => new Date(startOfUtcDay(now).getTime() + 86_400_000);

/** The allowance of one user: their own Fast limit when they have been given one. */
export const limitsFor = (limits: UsageLimits, userId: string): UsageLimits =>
  ({ ...limits, fast: limits.fastByUser?.[userId] ?? limits.fast });

/** Reads "userId=tokens,userId=tokens". A bad entry is an error, never a silently ignored one. */
export function parseUserLimits(value: string | undefined): Record<string, number> {
  const entries = (value ?? '').split(',').map(e => e.trim()).filter(Boolean);
  return Object.fromEntries(entries.map(entry => {
    const [userId, tokens, ...rest] = entry.split('=').map(part => part.trim());
    if (!userId || !tokens || rest.length || !/^\d+$/.test(tokens)) throw new Error(`Bad user token limit "${entry}": expected userId=tokens`);
    return [userId, Number(tokens)];
  }));
}

export function modeUsage(usage: UsageToday, limits: UsageLimits): Record<AiMode, ModeUsage> {
  const used: Record<AiMode, number> = { fast: 0, normal: 0, lite: 0 };
  for (const [provider, tokens] of Object.entries(usage.byProvider)) used[modeOfProvider(provider)] += tokens;
  const of = (mode: AiMode): ModeUsage => {
    const limit = mode === 'lite' ? null : limits[mode];
    return { used: used[mode], limit, allowed: limit === null || used[mode] < limit };
  };
  return { fast: of('fast'), normal: of('normal'), lite: of('lite') };
}
