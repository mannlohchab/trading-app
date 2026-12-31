import { expect, test } from "bun:test";
import { placeCard, TOUR_STEPS } from "../../app/lib/tour";

const view = { width: 1280, height: 800 };
const card = { width: 340, height: 200 };

test("the card goes beside the lit area and stays in the window", () => {
  // A sidebar row: to its right. Near the bottom: pulled up to fit.
  expect(placeCard({ left: 10, top: 100, width: 180, height: 30 }, card, view)).toEqual({ left: 204, top: 100 });
  expect(placeCard({ left: 10, top: 760, width: 180, height: 30 }, card, view)).toEqual({ left: 204, top: 588 });
  // A wide box: below it. A corner button: above it. A full-height bar on the right: to its left.
  expect(placeCard({ left: 300, top: 300, width: 700, height: 100 }, card, view)).toEqual({ left: 300, top: 414 });
  expect(placeCard({ left: 1200, top: 730, width: 60, height: 60 }, card, view)).toEqual({ left: 928, top: 516 });
  expect(placeCard({ left: 1220, top: 0, width: 60, height: 800 }, card, view)).toEqual({ left: 866, top: 12 });
});

test("with nothing to light up, or no room beside it, the card is in the middle", () => {
  expect(placeCard(null, card, view)).toEqual({ left: 470, top: 300 });
  expect(placeCard({ left: 0, top: 0, width: 1280, height: 800 }, card, view)).toEqual({ left: 470, top: 300 });
});

test("a step that lights something up names the page it is on", () => {
  for (const step of TOUR_STEPS) if (step.target) expect(step.page).toBeString();
});
