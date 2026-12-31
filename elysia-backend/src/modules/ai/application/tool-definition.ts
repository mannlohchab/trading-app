import { z } from 'zod';
import type { ResponseBlock } from '../domain/blocks';
import type { ToolSpec } from './ports';
import { coerceToSchema } from './tool-arguments';

/** Expected tool failures; the message goes back to the model so it can adjust. */
export class ToolInputError extends Error {}

// ---- Tool definitions ---------------------------------------------------------------------------

/**
 * `images`: pictures for the model to look at (data URLs), sent after the tool results.
 * `repeat`: the call only did again what this answer had already done, so it is no reason for another step.
 */
export type ToolOutcome = { result: unknown; blocks?: ResponseBlock[]; images?: string[]; repeat?: boolean };
export type AssistantTool = {
  spec: ToolSpec;
  /**
   * Output is only for the app (e.g. buttons). When every call in a step is terminal and the model
   * already wrote its answer in that step, the turn ends without another model round.
   */
  terminal?: boolean;
  /** Only reads, so calls next to each other in one step can run at the same time. */
  parallel?: boolean;
  run(args: unknown): Promise<ToolOutcome>;
};

/**
 * The schema as the model sees it, without what only the server needs: it is sent on every step, and
 * the arguments are still checked against the full schema. Limits a model could break by writing too
 * much (long texts, list sizes, ranges) stay; ids and symbols are copied, so theirs go.
 */
export function forModel(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(forModel);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'minLength' || key === 'pattern' || (key === 'format' && value === 'uuid')) continue;
    if (key === 'additionalProperties' && value === false) continue;
    if (key === 'exclusiveMinimum' && value === 0) continue;
    if (key === 'maxLength' && ((value as number) <= 30 || value === 64)) continue;
    if ((key === 'maximum' || key === 'minimum') && Math.abs(value as number) === Number.MAX_SAFE_INTEGER) continue;
    // Property names are the tool's own: one called "pattern" is not a keyword. Values (enum, default) stay as they are.
    if (key === 'properties') out[key] = Object.fromEntries(Object.entries(value as object).map(([name, s]) => [name, forModel(s)]));
    else out[key] = key === 'enum' || key === 'default' || key === 'const' || key === 'required' ? value : forModel(value);
  }
  return out;
}

/** `brief` shortens what the model is told about the arguments; they are still checked in full. */
export function defineTool<S extends z.ZodType>(name: string, description: string, schema: S, run: (args: z.infer<S>) => Promise<ToolOutcome>, options?: { terminal?: boolean; brief?: (parameters: Record<string, unknown>) => Record<string, unknown> }): AssistantTool {
  // Inline (no $ref): every parameter states its own type, which providers need to convert
  // text-written arguments ("200") into JSON values (200).
  const parameters = z.toJSONSchema(schema, { io: 'input', target: 'draft-7', reused: 'inline' }) as Record<string, unknown>;
  return {
    spec: { name, description, parameters: forModel(options?.brief ? options.brief(parameters) : parameters) as Record<string, unknown> },
    ...(options?.terminal && { terminal: true }),
    async run(raw) {
      const input = coerceToSchema(raw, parameters);
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        throw new ToolInputError(`Invalid arguments: ${parsed.error.issues.map(i => `${i.path.join('.') || 'args'}: ${i.message}${stringInsteadOfJson(input, i)}`).join('; ')}`);
      }
      return run(parsed.data);
    },
  };
}

/**
 * When a nested object or list arrives as a string that is not valid JSON, the plain "expected
 * object, received string" does not tell the model what to fix; this adds the parser's complaint.
 */
function stringInsteadOfJson(input: unknown, issue: z.core.$ZodIssue): string {
  if (issue.code !== 'invalid_type' || (issue.expected !== 'object' && issue.expected !== 'array')) return '';
  let value: unknown = input;
  for (const key of issue.path) value = value && typeof value === 'object' ? (value as Record<PropertyKey, unknown>)[key as PropertyKey] : undefined;
  if (typeof value !== 'string') return '';
  try {
    JSON.parse(value);
    return '';
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 120) : 'invalid JSON';
    return ` (it was sent as a string that is not valid JSON: ${reason}). Send it as a JSON ${issue.expected}, not a string, and check quotes and commas.`;
  }
}
