// Orderly stop for the API process. Every step has a time limit, so the whole stop fits in the
// container's 45-second grace period: an open chart's WebSocket used to keep `app.stop()` waiting
// until Docker killed the process. The market feeds stop last and save the minute still forming,
// so prices are recorded for as long as the process lives.

export type ShutdownSteps = {
  stopJobs(): Promise<unknown>;
  /** `closeActive` also closes open WebSockets and requests; without it, the server waits for them. */
  stopServer(closeActive: boolean): Promise<unknown>;
  stopMarket(): Promise<unknown>;
  stopMetrics(): Promise<unknown>;
  closeDatabase(): Promise<unknown>;
  log?: (message: string, error?: unknown) => void;
};

export const SHUTDOWN_LIMITS = {
  /** Running jobs may finish; one cut off is picked up again when its lease ends. */
  jobs: 20_000,
  /** Requests being answered (such as an AI reply) may finish. */
  requests: 8_000,
  /** Any other step. */
  step: 4_000,
};

export async function shutDown(steps: ShutdownSteps, limits = SHUTDOWN_LIMITS) {
  /** Runs one step; a failure or a timeout is logged and never blocks the steps after it. */
  const run = async (name: string, ms: number, step: () => Promise<unknown>, quiet = false) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), ms); });
    try {
      const outcome = await Promise.race([step().then(() => 'done' as const), timeout]);
      if (outcome === 'timeout' && !quiet) steps.log?.(`Shutdown: ${name} took over ${ms} ms; continuing`);
      return outcome === 'done';
    } catch (error) {
      steps.log?.(`Shutdown: ${name} failed`, error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  await run('background jobs', limits.jobs, () => steps.stopJobs());
  // Open charts never finish on their own, so running out of time here is normal.
  if (!await run('open requests', limits.requests, () => steps.stopServer(false), true)) {
    await run('closing connections', limits.step, () => steps.stopServer(true));
  }
  await run('market feeds', limits.step, () => steps.stopMarket());
  await run('metrics', limits.step, () => steps.stopMetrics());
  await run('database', limits.step, () => steps.closeDatabase());
}
