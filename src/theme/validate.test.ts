import { test } from "node:test";
import assert from "node:assert/strict";
import { defineTheme } from "./define.js";
import { validateTheme } from "./validate.js";
import { exampleTheme } from "./themes/example.theme.js";

function base(): Record<string, unknown> {
  return {
    clientName: "Sample Client",
    timeZone: "America/New_York",
    senderName: "Sample Analytics",
    brand: { color: "#1F6FEB" },
    logo: { svgPath: "./a.svg", faviconPath: "./b.svg" },
    fonts: {
      display: { family: "Inter", weights: [400, 700] },
      body: { family: "Inter", weights: [400, 700] },
    },
    defaultMode: "light",
    defaults: { kpiTarget: 0.03, defaultFunnel: "booking" },
  };
}

function errorsOf(input: unknown): string[] {
  const r = validateTheme(input);
  assert.equal(r.ok, false);
  return r.ok ? [] : r.errors;
}

test("example theme is valid and has a computed contrast-safe color", () => {
  assert.equal(exampleTheme.clientName, "Sample Client");
  assert.equal(exampleTheme.brand.color, "#1F6FEB");
  assert.match(exampleTheme.brand.colorContrastSafe ?? "", /^#[0-9A-F]{6}$/);
});

test("valid base passes", () => {
  assert.equal(validateTheme(base()).ok, true);
});

test("bad hex is rejected", () => {
  const t = { ...base(), brand: { color: "blue" } };
  assert.ok(errorsOf(t).some((e) => e.includes("brand.color must be a #RRGGBB")));
});

test("low-contrast brand is rejected with the ratio", () => {
  const t = { ...base(), brand: { color: "#FFEB3B" } };
  const errs = errorsOf(t);
  assert.ok(errs.some((e) => /brand\.color #FFEB3B is \d\.\d\d:1 against the light card surface; minimum 3:1/.test(e)));
});

test("brand that clears 3:1 on both surfaces passes in either default mode", () => {
  // #1F6FEB: about 4.6:1 on light, about 4.0:1 on dark.
  assert.equal(validateTheme({ ...base(), defaultMode: "light" }).ok, true);
  assert.equal(validateTheme({ ...base(), defaultMode: "dark" }).ok, true);
});

test("brand below 3:1 on the light surface only names the light surface", () => {
  // #FFEB3B: about 1.2:1 on light, about 15:1 on dark.
  for (const defaultMode of ["light", "dark"]) {
    const errs = errorsOf({ ...base(), brand: { color: "#FFEB3B" }, defaultMode });
    assert.equal(errs.length, 1);
    assert.match(errs[0] ?? "", /#FFEB3B is \d+\.\d\d:1 against the light card surface; minimum 3:1/);
  }
});

test("brand below 3:1 on the dark surface only names the dark surface", () => {
  // #1A2B3C: about 14:1 on light, about 1.3:1 on dark.
  for (const defaultMode of ["light", "dark"]) {
    const errs = errorsOf({ ...base(), brand: { color: "#1A2B3C" }, defaultMode });
    assert.equal(errs.length, 1);
    assert.match(errs[0] ?? "", /#1A2B3C is \d+\.\d\d:1 against the dark card surface; minimum 3:1/);
  }
});

test("bad time zone is rejected", () => {
  assert.ok(errorsOf({ ...base(), timeZone: "Mars/Olympus" }).some((e) => e.includes("timeZone")));
});

test("unknown top-level key is rejected", () => {
  assert.ok(errorsOf({ ...base(), layout: {} }).some((e) => e.includes("Unknown theme key: layout")));
});

test("bad weights, kpiTarget and lead events are rejected", () => {
  const t = {
    ...base(),
    fonts: { display: { family: "Inter", weights: [] }, body: { family: "Inter", weights: [450] } },
    defaults: { kpiTarget: 1.5, defaultFunnel: "" },
    leadEvents: { form_submit: "" },
  };
  const errs = errorsOf(t).join("\n");
  assert.match(errs, /fonts\.display\.weights/);
  assert.match(errs, /fonts\.body\.weights/);
  assert.match(errs, /kpiTarget/);
  assert.match(errs, /defaultFunnel/);
  assert.match(errs, /leadEvents\.form_submit/);
});

test("defineTheme throws listing problems", () => {
  assert.throws(
    () =>
      defineTheme({
        clientName: "",
        timeZone: "America/New_York",
        senderName: "x",
        brand: { color: "#1F6FEB" },
        logo: { svgPath: "a", faviconPath: "b" },
        fonts: {
          display: { family: "Inter", weights: [400] },
          body: { family: "Inter", weights: [400] },
        },
        defaultMode: "light",
        defaults: { kpiTarget: 0.1, defaultFunnel: "f" },
      }),
    /clientName must be a non-empty string/,
  );
});

test("type lock: layout, sizes and semantic colors are compile errors", () => {
  assert.throws(() =>
    defineTheme({
      clientName: "Sample Client",
      timeZone: "America/New_York",
      senderName: "Sample Analytics",
      brand: { color: "#1F6FEB" },
      logo: { svgPath: "./a.svg", faviconPath: "./b.svg" },
      fonts: {
        display: { family: "Inter", weights: [400] },
        body: { family: "Inter", weights: [400] },
      },
      defaultMode: "light",
      defaults: { kpiTarget: 0.03, defaultFunnel: "booking" },
      // @ts-expect-error layout is not part of ThemeInput
      layout: {},
    }),
  );
  assert.throws(() =>
    defineTheme({
      clientName: "Sample Client",
      timeZone: "America/New_York",
      senderName: "Sample Analytics",
      // @ts-expect-error semantic colors cannot be authored
      brand: { color: "#1F6FEB", goodColor: "#00FF00" },
      logo: { svgPath: "./a.svg", faviconPath: "./b.svg" },
      fonts: {
        display: { family: "Inter", weights: [400] },
        body: { family: "Inter", weights: [400] },
      },
      defaultMode: "light",
      defaults: { kpiTarget: 0.03, defaultFunnel: "booking" },
    }),
  );
  assert.throws(() =>
    defineTheme({
      clientName: "Sample Client",
      timeZone: "America/New_York",
      senderName: "Sample Analytics",
      brand: { color: "#1F6FEB" },
      logo: { svgPath: "./a.svg", faviconPath: "./b.svg" },
      fonts: {
        display: { family: "Inter", weights: [400] },
        body: { family: "Inter", weights: [400] },
      },
      defaultMode: "light",
      defaults: { kpiTarget: 0.03, defaultFunnel: "booking" },
      // @ts-expect-error radius is not part of ThemeInput
      radius: 4,
    }),
  );
});
