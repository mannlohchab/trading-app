// Writes the note about an uploaded file with one of the chat models (no tools), so later turns can
// recall the file without sending it again. Pictures go to the models that take pictures, in order, until one answers.
import { DESCRIBE_DOCUMENT_PROMPT, DESCRIBE_IMAGE_PROMPT, describeKind, quotedName } from '../domain/attachments';
import type { AttachmentDescriber, ChatModelProvider, ModelProfile } from '../application/ports';

/** Document text sent for the note: the start of the file says what it is. */
const DESCRIBE_TEXT_CHARS = 24_000;

export function modelDescriber(deps: { providers: ChatModelProvider[]; models: ModelProfile[]; order: string[] }): AttachmentDescriber | undefined {
  const providers = new Map(deps.providers.map(p => [p.name, p]));
  const usable = deps.models.filter(m => providers.has(m.provider));
  const ranked = [...deps.order.map(id => usable.find(m => m.id === id)).filter((m): m is ModelProfile => !!m), ...usable];
  const forText = ranked[0];
  const forImages = [...new Set(ranked.filter(m => m.supportsImages))];
  if (!forText) return undefined;

  return {
    async describe(input) {
      const candidates = input.kind === 'image' ? forImages : [forText];
      if (!candidates.length || (input.kind === 'image' && !input.image)) throw new Error('No model here can read pictures.');
      const kind = describeKind({ kind: input.kind, contentType: input.kind === 'image' ? 'image/png' : 'text/plain', pages: input.pages });
      const user = input.kind === 'image'
        ? { role: 'user' as const, content: `The picture ${quotedName(input.fileName)}.`, images: [input.image!] }
        : { role: 'user' as const, content: `The document ${quotedName(input.fileName)} (${kind}${input.pages ? `, ${input.pages} pages` : ''}):\n<<<\n${(input.text ?? '').slice(0, DESCRIBE_TEXT_CHARS)}\n>>>` };
      let failure: unknown;
      for (const model of candidates) {
        try {
          let text = '';
          for await (const event of providers.get(model.provider)!.stream({
            model: model.providerModel,
            messages: [{ role: 'system', content: input.kind === 'image' ? DESCRIBE_IMAGE_PROMPT : DESCRIBE_DOCUMENT_PROMPT }, user],
            maxOutputTokens: 700,
            temperature: 0.2,
            disableThinking: true,
          })) {
            if (event.type === 'text') text += event.delta;
          }
          return text;
        } catch (error) { failure = error; }
      }
      throw failure;
    },
  };
}
