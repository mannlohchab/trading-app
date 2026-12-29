import { describe, expect, test } from 'bun:test';
import { Elysia } from 'elysia';
import { SHUTDOWN_LIMITS, shutDown } from '../src/shutdown';

const LIMITS = { jobs: 100, requests: 100, step: 500 };

describe('shutdown', () => {
  test('an open WebSocket does not hold it up, and the market feeds stop after the server', async () => {
    const app = new Elysia().ws('/ws', { message() {} }).listen(0);
    const socket = new WebSocket(`ws://localhost:${app.server!.port}/ws`);
    await new Promise(resolve => { socket.onopen = resolve; });
    const closed = new Promise<number>(resolve => { socket.onclose = event => resolve(event.code); });
    const order: string[] = [];
    await shutDown({
      stopJobs: async () => { order.push('jobs'); },
      stopServer: async closeActive => { await app.stop(closeActive); order.push('server'); },
      stopMarket: async () => { order.push('market'); },
      stopMetrics: async () => {},
      closeDatabase: async () => { order.push('database'); },
    }, LIMITS);
    expect(order.at(-2)).toBe('market');
    expect(order.at(-1)).toBe('database');
    expect(await closed).toBeGreaterThan(0);
  });

  test('a stuck or failing step does not stop the feeds from saving', async () => {
    let saved = false;
    const logs: string[] = [];
    await shutDown({
      stopJobs: () => new Promise(() => {}),
      stopServer: async () => { throw new Error('no server'); },
      stopMarket: async () => { saved = true; },
      stopMetrics: async () => {},
      closeDatabase: async () => {},
      log: message => logs.push(message),
    }, LIMITS);
    expect(saved).toBe(true);
    expect(logs[0]).toContain('background jobs');
  });

  test('the limits together stay inside the 45-second container grace period', () => {
    expect(SHUTDOWN_LIMITS.jobs + SHUTDOWN_LIMITS.requests + 4 * SHUTDOWN_LIMITS.step).toBeLessThan(45_000);
  });
});
