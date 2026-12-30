// The same shortcuts on every keyboard: the chart frame's rule and the React pages' rule must agree.
import { expect, test } from "bun:test";
import { latinKey, matchesCombo, type KeyLike } from "../../app/lib/shortcuts";
import { typedDecimal } from "../../app/lib/paper-sizing";
import { latinKey as frameKey, isTextEntry } from "../../public/terminal/js/core/keyboard.js";

const press = (key: string, code: string, more: Partial<KeyLike> = {}): KeyLike =>
  ({ key, code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...more });

const LAYOUTS: [string, KeyLike, string][] = [
  ["US", press("z", "KeyZ"), "z"],
  ["Caps Lock", press("Z", "KeyZ"), "z"],
  ["French AZERTY", press("z", "KeyW"), "z"],
  ["German QWERTZ", press("z", "KeyY"), "z"],
  ["Dvorak", press("z", "Slash"), "z"],
  ["Russian", press("я", "KeyZ"), "z"],
  ["Hindi", press("ॆ", "KeyZ"), "z"],
  ["Greek", press("ζ", "KeyZ"), "z"],
  ["Mac Option", press("Ω", "KeyZ", { altKey: true }), "z"],
  ["Mac Option dead key", press("Dead", "KeyE", { altKey: true }), "e"],
  ["AZERTY comma on the US M key", press(",", "KeyM"), ""],
  ["number pad", press("7", "Numpad7"), ""],
  ["arrow", press("ArrowLeft", "Numpad4"), ""],
];

for (const [layout, event, letter] of LAYOUTS) {
  test(`${layout}: ${event.key} means "${letter}"`, () => {
    expect(latinKey(event)).toBe(letter);
    expect(frameKey(event)).toBe(letter);
  });
}

test("combinations follow the layout, and digits work from the top row and the number pad", () => {
  expect(matchesCombo("Mod+Z", press("я", "KeyZ", { ctrlKey: true }), false)).toBe(true);
  expect(matchesCombo("Mod+Z", press("z", "KeyW", { metaKey: true }), true)).toBe(true);
  expect(matchesCombo("Mod+Z", press("w", "KeyZ", { ctrlKey: true }), false)).toBe(false);
  expect(matchesCombo("Alt+T", press("†", "KeyT", { altKey: true }), true)).toBe(true);
  expect(matchesCombo("Alt+1", press("&", "Digit1", { altKey: true }), false)).toBe(true);
  expect(matchesCombo("Alt+1", press("1", "Numpad1", { altKey: true }), false)).toBe(true);
});

test("composing and AltGr are typing, not shortcuts", () => {
  expect(isTextEntry({ isComposing: true })).toBe(true);
  expect(isTextEntry({ keyCode: 229 })).toBe(true);
  expect(isTextEntry({ getModifierState: (k: string) => k === "AltGraph" })).toBe(true);
  expect(isTextEntry({ key: "a", getModifierState: () => false })).toBe(false);
});

test("a decimal comma is read only where the locale writes one", () => {
  expect(typedDecimal("1,2650", "de-DE")).toBe("1.2650");
  expect(typedDecimal("65,000", "en-US")).toBe("65,000");
  expect(typedDecimal("65,000", "en-IN")).toBe("65,000");
});
