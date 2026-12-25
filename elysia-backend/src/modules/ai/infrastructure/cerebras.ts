// Cerebras Inference, an optional second paid provider (CEREBRAS_API_KEY). It speaks the OpenAI wire
// format, so the MiMo client does the streaming; only the fields below differ.
// Docs: https://inference-docs.cerebras.ai (read 2026-12-24).
import type { ChatRequest } from '../application/ports';
import { MimoChatProvider, type MimoOptions } from './mimo';

export const CEREBRAS_BASE_URL = 'https://api.cerebras.ai/v1';

export class CerebrasChatProvider extends MimoChatProvider {
  override readonly name = 'cerebras';

  constructor(options: Pick<MimoOptions, 'apiKey' | 'baseUrl' | 'fetch' | 'timeoutMs' | 'stallMs'>) {
    super({ ...options, baseUrl: options.baseUrl ?? CEREBRAS_BASE_URL, label: 'Cerebras', authHint: '' });
  }

  protected override dialect(request: ChatRequest): Record<string, unknown> {
    // Qwen can stop thinking altogether; gpt-oss only goes down to "low".
    const effort = request.disableThinking ? (request.model.startsWith('gpt-oss') ? 'low' : 'none') : request.reasoningEffort;
    return {
      max_completion_tokens: request.maxOutputTokens,
      ...(effort && { reasoning_effort: effort }),
      // Keeps one conversation on the machine that holds its cached prompt.
      ...(request.sessionId && { prompt_cache_key: request.sessionId }),
    };
  }
}
