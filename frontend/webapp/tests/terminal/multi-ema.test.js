import { expect, test } from 'bun:test';
import { computeIndicator, resolveInputs, INDICATORS } from '../../public/terminal/js/indicators/registry.js';
import { ema } from '../../public/terminal/js/indicators/lib.js';

const close = Float64Array.from({ length: 200 }, (_, i) => 100 + 10 * Math.sin(i / 9) + i / 20);
const bars = { time: Float64Array.from(close, (_, i) => i * 60), open: close, high: close, low: close, close, volume: Float64Array.from(close, () => 1) };

test('Double EMA draws two lines and Triple EMA three, each with its own length and style row', () => {
  for (const [id, name, keys] of [['ema2', 'Double EMA', ['fast', 'slow']], ['ema3', 'Triple EMA', ['fast', 'medium', 'slow']]]) {
    const def = INDICATORS[id];
    expect(def.name).toBe(name);
    expect(def.plots.map((p) => p.key)).toEqual(keys);
    expect(new Set(def.plots.map((p) => p.color)).size).toBe(keys.length);
    expect(def.inputs.map((i) => i.key)).toEqual([...keys, 'source']);
    const inputs = resolveInputs(def, { fast: 5 });
    const { plots } = computeIndicator(id, bars, { fast: 5 });
    for (const k of keys) expect(plots[k]).toBeDefined();
    for (const k of keys) expect(Array.from(plots[k])).toEqual(Array.from(ema(close, inputs[k])));
    expect(plots.fast[199]).not.toBe(plots.slow[199]);
  }
});

test('charts saved with the one-line formulas keep them', () => {
  expect(Object.keys(computeIndicator('dema', bars, { length: 20 }).plots)).toEqual(['ma']);
  expect(Object.keys(computeIndicator('tema', bars, { length: 20 }).plots)).toEqual(['ma']);
});
