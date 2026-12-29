// One short, tool-less call to a chat model that writes text: the running summary of a long chat.
// Tries the chat models in order (the default first) until one answers. Not counted against the
// user's daily allowance: it is the app's own housekeeping, a few hundred tokens per long chat.
import type { ChatModelProvider, ModelProfile } from '../application/ports';
import type { Summarise } from '../application/memory-ports';

export function modelSummariser(deps: { providers: ChatModelProvider[]; models: ModelProfile[]; order: string[]; timeoutMs?: number }): Summarise | undefined {
  const providers = new Map(deps.providers.map(p => [p.name, p]));
  const usable = deps.models.filter(m => providers.has(m.provider));
  const ranked = [...new Set([...deps.order.map(id => usable.find(m => m.id === id)).filter((m): m is ModelProfile => !!m), ...usable])];
  if (!ranked.length) return undefined;

  return async ({ system, text }) => {
    let failure: unknown = new Error('No model wrote a summary.');
    for (const model of ranked.slice(0, 3)) {
      try {
        let out = '';
        for await (const event of providers.get(model.provider)!.stream({
          model: model.providerModel,
          messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
          maxOutputTokens: 600,
          temperature: 0.2,
          disableThinking: true,
          signal: AbortSignal.timeout(deps.timeoutMs ?? 45_000),
        })) {
          if (event.type === 'text') out += event.delta;
        }
        if (out.trim()) return out;
      } catch (error) { failure = error; }
    }
    throw failure;
  };
}
