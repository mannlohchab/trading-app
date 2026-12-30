// Keyboard layouts. Kept in step with app/lib/shortcuts.ts, which the React pages use.

/** The Latin letter a shortcut means, or ''. The typed letter wins (AZERTY, Dvorak); layouts that type no Latin
 *  letter (Hindi, Russian, Greek…, or ⌥ on a Mac) fall back to the key's place on the board. */
export function latinKey(e) {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  const other = e.key.charCodeAt(0) > 127 || (e.key === 'Dead' && e.altKey);
  return (other && /^Key([A-Z])$/.exec(e.code || '')?.[1].toLowerCase()) || '';
}

/** A key that is part of typing a character (an input method composing, or AltGr), never a shortcut. */
export const isTextEntry = e => !!(e.isComposing || e.keyCode === 229 || e.getModifierState?.('AltGraph'));
