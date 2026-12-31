// What the model is sent about a tool's arguments, against what the server checks.
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineTool, ToolInputError } from '../../src/modules/ai/application/tool-definition';

describe('tool schemas sent to the model', () => {
  const tool = defineTool('t', 'd', z.strictObject({
    id: z.uuid(),
    symbol: z.string().min(2).max(30),
    text: z.string().min(1).max(300).describe('What to say'),
    price: z.number().positive().optional(),
    count: z.number().int().min(1).max(10).default(5),
    // Named like a keyword: a property, so it stays.
    pattern: z.enum(['a', 'b']).optional(),
  }), async args => ({ result: args }));
  const id = '00000000-0000-4000-8000-0000000000aa';

  test('leave out what only the server needs, and keep types, names, options and useful limits', () => {
    expect(tool.spec.parameters).toEqual({
      type: 'object',
      properties: {
        id: { type: 'string' },
        symbol: { type: 'string' },
        text: { type: 'string', maxLength: 300, description: 'What to say' },
        price: { type: 'number' },
        count: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
        pattern: { type: 'string', enum: ['a', 'b'] },
      },
      required: ['id', 'symbol', 'text'],
    });
  });

  test('the arguments are still checked in full', async () => {
    const good = { id, symbol: 'BTCUSDT', text: 'hi' };
    expect((await tool.run(good)).result).toMatchObject({ ...good, count: 5 });
    for (const bad of [{ id: 'x' }, { symbol: 'B' }, { symbol: 'B'.repeat(31) }, { text: '' }, { price: 0 }, { count: 11 }, { extra: 1 }]) {
      await expect(tool.run({ ...good, ...bad })).rejects.toBeInstanceOf(ToolInputError);
    }
  });
});
