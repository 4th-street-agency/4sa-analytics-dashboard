import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CARD_SURFACE_DARK,
  CARD_SURFACE_LIGHT,
  MARK_MIN_CONTRAST,
  contrastRatio,
  contrastSafeVariant,
  relativeLuminance,
} from "./contrast.js";

test("relative luminance of black and white", () => {
  assert.equal(relativeLuminance("#000000"), 0);
  assert.ok(Math.abs(relativeLuminance("#FFFFFF") - 1) < 1e-9);
});

test("black on white is 21:1 in either argument order", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#FFFFFF") - 21) < 1e-9);
  assert.ok(Math.abs(contrastRatio("#FFFFFF", "#000000") - 21) < 1e-9);
});

test("identical colors are 1:1", () => {
  assert.ok(Math.abs(contrastRatio("#1F6FEB", "#1F6FEB") - 1) < 1e-9);
});

test("known pair: #777777 on white is about 4.48:1", () => {
  assert.ok(Math.abs(contrastRatio("#777777", "#FFFFFF") - 4.48) < 0.01);
});

test("invalid hex throws", () => {
  assert.throws(() => relativeLuminance("blue"));
});

test("contrastSafeVariant returns the brand when it already passes", () => {
  assert.equal(contrastSafeVariant("#1F6FEB", "light"), "#1F6FEB");
});

test("contrastSafeVariant darkens a pale brand on the light surface", () => {
  const v = contrastSafeVariant("#7FB3FF", "light");
  assert.ok(v !== null);
  assert.notEqual(v, "#7FB3FF");
  assert.ok(contrastRatio(v, CARD_SURFACE_LIGHT) >= MARK_MIN_CONTRAST);
});

test("contrastSafeVariant lightens a dark brand on the dark surface", () => {
  const v = contrastSafeVariant("#1A2B3C", "dark");
  assert.ok(v !== null);
  assert.notEqual(v, "#1A2B3C");
  assert.ok(contrastRatio(v, CARD_SURFACE_DARK) >= MARK_MIN_CONTRAST);
});
