// How long a backtesting session is actively worked on (pure; tests/terminal/replay-activity.test.js).
// Time counts while the tab is visible and the replay is playing, or the trader used it in the last
// two minutes. replay.js ticks this every few seconds and sends what take() returns.
export const IDLE_MS = 120_000;
/** A longer gap between ticks means the machine slept or the tab was frozen: it does not count. */
export const MAX_TICK_MS = 10_000;
/** The most the server accepts in one report. */
export const MAX_REPORT_MS = 120_000;

export class ActivityMeter {
  constructor(now = Date.now()) { this.last = now; this.used = now; this.ms = 0; }
  touch(now = Date.now()) { this.used = now; }
  tick({ playing = false, visible = true } = {}, now = Date.now()) {
    const gap = now - this.last;
    this.last = now;
    if (visible && gap > 0 && gap <= MAX_TICK_MS && (playing || now - this.used <= IDLE_MS)) this.ms += gap;
  }
  /** Time to report, removed from the meter (whole milliseconds, capped); 0 when there is none. */
  take() { const n = Math.min(MAX_REPORT_MS, Math.floor(this.ms)); this.ms -= n; return n; }
  /** A report that failed goes back to be sent later. */
  putBack(n) { this.ms += n; }
}
