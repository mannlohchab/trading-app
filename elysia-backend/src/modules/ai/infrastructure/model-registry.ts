import type { ModelProfile } from '../application/ports';
import { FREE_NEMOTRON_MODEL, FREE_VISION_MODEL } from '../domain/free-nemotron';

/**
 * The app's main models (Xiaomi MiMo Token Plan). When a MiMo key is set these are the only chat
 * models offered. Pro is the default and flash its fallback; ultraspeed is refused by plans that do
 * not include it ("Unsupported model"), so it is only used when AI_DEFAULT_MODEL or the user names it.
 * Hidden thinking is off: on 2026-12-26 it took the median reply from 6 s to 14 s in bench/agent-eval.
 * Checks that relied on it (e.g. two prices that disagree) are made in code: domain/price-check.
 */
export const MIMO_MODELS: ModelProfile[] = [
  { id: 'mimo-pro', provider: 'mimo', providerModel: 'mimo-v2.6-pro', label: 'MiMo Pro', supportsTools: true, supportsImages: true, contextWindow: 128_000, maxOutputTokens: 8192, thinkingOff: true },
  { id: 'mimo-flash', provider: 'mimo', providerModel: 'mimo-v2.6-flash', label: 'MiMo Flash', supportsTools: true, supportsImages: true, contextWindow: 128_000, maxOutputTokens: 4096, thinkingOff: true },
  { id: 'mimo-ultraspeed', provider: 'mimo', providerModel: 'mimo-v2.6-pro-ultraspeed', label: 'MiMo Pro Ultraspeed', supportsTools: true, supportsImages: true, contextWindow: 128_000, maxOutputTokens: 8192, thinkingOff: true },
];
export const MIMO_DEFAULT_MODEL = 'mimo-pro';
/** What answers when the first model cannot; the model already tried is skipped. */
export const MIMO_FALLBACK_MODELS = ['mimo-pro', 'mimo-flash'];

/**
 * Cerebras, offered when CEREBRAS_API_KEY is set. Very fast, but with tight per-minute token limits,
 * so it backs MiMo up unless AI_DEFAULT_MODEL names one of these.
 */
export const CEREBRAS_MODELS: ModelProfile[] = [
  { id: 'cerebras-qwen', provider: 'cerebras', providerModel: 'qwen-3.8-27b', label: 'Qwen 3.8 27B (Cerebras)', supportsTools: true, supportsImages: true, contextWindow: 128_000, maxOutputTokens: 8192, reasoningEffort: 'low' },
  { id: 'cerebras-gpt-oss', provider: 'cerebras', providerModel: 'gpt-oss-120b', label: 'GPT-OSS 120B (Cerebras)', supportsTools: true, contextWindow: 128_000, maxOutputTokens: 8192, reasoningEffort: 'low' },
];

/** Default chat model. OpenRouter's free Nemotron endpoint; the provider refuses any other id. */
export const NEMOTRON_FREE_MODEL: ModelProfile = {
  id: 'nemotron-free',
  provider: 'openrouter',
  providerModel: FREE_NEMOTRON_MODEL,
  label: 'Nemotron 3.5 Super',
  supportsTools: true,
  // Nvidia's free endpoint refuses every picture at times (503 from its safety screening, seen
  // 2026-12-23) while text works; FREE_VISION_PROFILE then takes the question.
  supportsImages: true,
  contextWindow: 128_000,
  maxOutputTokens: 4096,
};

/** Free model that reads pictures and calls tools: used for a turn whose picture Nemotron refused. */
export const FREE_VISION_PROFILE: ModelProfile = {
  id: 'particle-free',
  provider: 'openrouter',
  providerModel: FREE_VISION_MODEL,
  label: 'Particle 1',
  supportsTools: true,
  supportsImages: true,
  contextWindow: 128_000,
  maxOutputTokens: 4096,
};

/**
 * Models verified end to end (streaming + tool calls + answering from tool results) on Workers AI.
 * Add a model here (or a profile for another provider) to make it selectable.
 */
export const WORKERS_AI_MODELS: ModelProfile[] = [
  {
    // Default since 2026-11-12: in a live comparison it was the only model on the Workers Free plan
    // that used every tool correctly and never wrote raw code. It reasons before answering, and
    // that hidden thinking counts against max tokens, so the budget is larger than the others'.
    id: 'gpt-oss-120b',
    provider: 'workers-ai',
    providerModel: '@cf/openai/gpt-oss-120b',
    label: 'GPT-OSS 120B',
    supportsTools: true,
    contextWindow: 128_000,
    maxOutputTokens: 4096,
    reasoningEffort: 'low',
  },
  {
    id: 'llama-4-scout',
    provider: 'workers-ai',
    providerModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
    label: 'Llama 4 Scout',
    supportsTools: true,
    contextWindow: 131_000,
    maxOutputTokens: 1024,
  },
  {
    id: 'mistral-small-3.1',
    provider: 'workers-ai',
    providerModel: '@cf/mistralai/mistral-small-3.1-24b-instruct',
    label: 'Mistral Small 3.1',
    supportsTools: true,
    contextWindow: 128_000,
    maxOutputTokens: 1024,
  },
];
