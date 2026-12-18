// Copy answer (app/lib/plain-text.ts): markdown out, readable text in.
import { expect, test } from "bun:test";
import { plainText } from "../../app/lib/plain-text";

test("headings, bold, italics, code and links lose their markup", () => {
  expect(plainText("## Outlook\n**Nifty** is *range-bound* near `24,500`. See [NSE](https://www.nseindia.com).")).toBe(
    "Outlook\nNifty is range-bound near 24,500. See NSE (https://www.nseindia.com).",
  );
});

test("lists become bullets and table rulers go", () => {
  expect(plainText("- one\n* two\n\n| A | B |\n|---|:--:|\n| 1 | 2 |")).toBe("• one\n• two\n\n| A | B |\n\n| 1 | 2 |");
});

test("stars in numbers and maths stay", () => {
  expect(plainText("Risk 2 * 1.5 = 3")).toBe("Risk 2 * 1.5 = 3");
  expect(plainText("a\r\n\r\n\r\n\r\nb")).toBe("a\n\nb");
});
