// Encodes uploaded videos in the background, a few at a time. The queue is in memory; the
// `processing` rows in the database are the durable record, and start-up queues them again.
export type VideoJob = (mediaId: string, signal: AbortSignal) => Promise<void>;

export class VideoQueue {
  private readonly waiting: string[] = [];
  private readonly running = new Map<string, Promise<void>>();
  private readonly stopper = new AbortController();
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly job: VideoJob, private readonly concurrency: number, private readonly onError: (mediaId: string, error: unknown) => void = () => {}) {}

  enqueue(mediaId: string): void {
    if (this.stopper.signal.aborted || this.waiting.includes(mediaId) || this.running.has(mediaId)) return;
    this.waiting.push(mediaId);
    this.pump();
  }

  get size() { return this.waiting.length + this.running.size; }

  private pump(): void {
    while (this.running.size < this.concurrency && this.waiting.length) {
      const mediaId = this.waiting.shift()!;
      const work = this.job(mediaId, this.stopper.signal)
        .catch(error => this.onError(mediaId, error))
        .finally(() => {
          this.running.delete(mediaId);
          this.pump();
          if (!this.size) for (const wake of this.idleWaiters.splice(0)) wake();
        });
      this.running.set(mediaId, work);
    }
  }

  /** Resolves when nothing is queued or running. */
  idle(): Promise<void> {
    return this.size ? new Promise(resolve => this.idleWaiters.push(resolve)) : Promise.resolve();
  }

  /** Stops taking work and cancels what is running (ffmpeg is killed). Interrupted videos stay `processing` and resume at the next start. */
  async stop(): Promise<void> {
    this.waiting.length = 0;
    this.stopper.abort();
    await Promise.allSettled([...this.running.values()]);
  }
}
