import { expect, it } from "vitest";
import { phoneTakeoverGestureAction } from "./phone-takeover-preview.js";

it("maps gestures to snapshot coordinates and ignores touches outside the image", () => {
  const start = { x: 12, y: 24 };
  expect(phoneTakeoverGestureAction(start, { x: 13, y: 25 }, 100, 200)).toEqual({
    kind: "tap",
    point: { x: 130, y: 125 },
  });
  expect(phoneTakeoverGestureAction(start, { x: 0, y: 199.9 }, 100, 200)).toEqual({
    kind: "swipe",
    start: { x: 120, y: 120 },
    end: { x: 0, y: 999 },
  });
  expect(phoneTakeoverGestureAction(start, { x: 100, y: 25 }, 100, 200)).toBeUndefined();
});
