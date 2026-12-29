// OpenRouter speech-to-text for the chat microphone. Secrets stay in env; missing key → no microphone.
import { AiProviderError } from '../application/errors';

/** Fish Audio marks speakers (`<|speaker:0|>`) and sounds (`[volume up]`); neither was said. */
const MARKERS = /<\|[^|>]*\|>|\[[^\][]{1,40}\]/g;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Turns a recording into text through OpenRouter's audio transcription endpoint. */
export class OpenRouterStt {
  constructor(
    private readonly options: { apiKey: string; model: string; baseUrl?: string; fetch?: Fetcher; timeoutMs?: number },
  ) {}

  /** `wavBase64`: a WAV file as base64. Resolves to an empty string when nothing was said. */
  async transcribe(wavBase64: string, signal?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 60_000);
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? 'https://openrouter.ai/api/v1'}/audio/transcriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://tradinggurukul.app',
          'X-Title': 'TradingGurukul',
        },
        body: JSON.stringify({ model: this.options.model, input_audio: { data: wavBase64, format: 'wav' } }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted) throw new AiProviderError('AI_TIMEOUT', 'Transcribing took too long. Try again.', true);
      throw new AiProviderError('AI_PROVIDER_ERROR', 'Could not reach the transcription service.', true);
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      console.warn(`[ai] transcription failed (${response.status}): ${detail}`);
      if (response.status === 429) throw new AiProviderError('AI_RATE_LIMITED', 'Voice typing has reached its free limit. Try again later.', true);
      if (response.status === 401 || response.status === 403) throw new AiProviderError('AI_AUTH_ERROR', 'Voice typing is not available right now.', false);
      throw new AiProviderError('AI_PROVIDER_ERROR', 'Could not turn that recording into text. Try again.', response.status >= 500);
    }
    const body = (await response.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof body?.text !== 'string') throw new AiProviderError('AI_PROVIDER_ERROR', 'Could not turn that recording into text. Try again.', true);
    return body.text.replace(MARKERS, ' ').replace(/\s+/g, ' ').trim();
  }
}
