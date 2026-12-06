/**
 * Every `var(--pr-…)` a page references must actually be defined.
 *
 * This is the root cause behind tester findings TC06 and TC09. An undefined
 * custom property makes the *whole* CSS declaration invalid and dropped — so
 * `background: var(--pr-brand-600)` painted nothing, and the RCPA
 * prescription-source chips became white text on a white card the moment they
 * were selected. Coverage's doctor fields lost their fill the same way.
 *
 * Nothing catches this: it type-checks, it builds, and it only shows up when a
 * human looks at the right screen in the right state. Eight tokens were missing
 * across twenty-odd references when this was written.
 *
 * Run with the Playwright suite (`npm run e2e`). It reads files only — no
 * browser and no dev server needed:
 *   PLAYWRIGHT_NO_SERVER=1 npx playwright test e2e/design-tokens.spec.ts
 */
import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "e2e") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Tokens declared in the **base** `:root` block, i.e. the values that apply
 * before any theme override.
 *
 * Scoped to `:root` on purpose. Scanning the whole file would count a token
 * that exists only inside `.dark`, and such a token is still undefined in the
 * light theme — the very failure this test exists to catch. `.dark` overrides
 * a base value; it cannot introduce one.
 */
function declaredTokens(): Set<string> {
  const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
  const start = css.indexOf(":root {");
  const end = css.indexOf("\n}", start);
  expect(start, "no :root block in globals.css").toBeGreaterThan(-1);
  const base = css.slice(start, end);
  // `@theme` above :root also declares non-prefixed design values; only the
  // --pr-* namespace is what pages reference.
  return new Set([...base.matchAll(/(--pr-[a-z0-9-]+)\s*:/g)].map((m) => m[1]!));
}

/**
 * References, minus the ones written as `var(--token, fallback)` — a fallback
 * makes the declaration valid even when the token is missing, so those cannot
 * produce the invisible-text failure.
 */
function referencedTokens(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of sourceFiles(join(ROOT, "app"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/var\((--pr-[a-z0-9-]+)\s*([,)])/g)) {
      if (match[2] === ",") continue; // has a fallback
      const rel = file.slice(ROOT.length + 1).replace(/\\/g, "/");
      found.set(match[1]!, [...(found.get(match[1]!) ?? []), rel]);
    }
  }
  return found;
}

test("every referenced design token is defined", () => {
  const declared = declaredTokens();
  const missing = [...referencedTokens()]
    .filter(([token]) => !declared.has(token))
    .map(([token, files]) => `${token} — ${[...new Set(files)].join(", ")}`);

  expect(missing, `Undefined tokens make the whole declaration invalid:\n${missing.join("\n")}`)
    .toEqual([]);
});

/**
 * Tokens whose value in a given block is a raw hex literal — the ones that
 * actually carry a colour rather than deriving one.
 *
 * Aliases (`--pr-brand: var(--pr-brand-500)`) and the `color-mix` tints are
 * excluded on purpose: they re-resolve against whichever theme block is active,
 * so they follow the theme automatically and need no override of their own.
 */
function hexTokens(block: string): Map<string, string> {
  const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
  const start = css.indexOf(block);
  expect(start, `no ${block} block in globals.css`).toBeGreaterThan(-1);
  const end = css.indexOf("\n}", start);
  const body = css.slice(start, end);
  const pairs = [...body.matchAll(/(--pr-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)];
  return new Map(pairs.map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

/** WCAG 2.x relative luminance. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/*
 * Trap 1 of the 2026-08 web retheme.
 *
 * The brand moved from indigo `#2347a6` (8.6:1 on white) to mobile's teal
 * `#008080`, which is 4.77:1 — over AA by a hair on a plain surface, and 4.30:1
 * once it sits on the 8%-brand tint this app uses for chips, i.e. failing. So
 * every place that painted brand-coloured *text* moved to `--pr-brand-600`,
 * following the rule mobile's own tokens state: "brand500 is only safe as a
 * background behind white. For brand-coloured text on a light surface use
 * brand600/brand700."
 *
 * Without these two tests the next hue change reintroduces the regression
 * silently — it looks perfectly fine in a screenshot.
 */
test("the brand token used for text clears AA in both themes", () => {
  for (const block of [":root {", ".dark {"]) {
    const tokens = hexTokens(block);
    const ratio = contrast(tokens.get("--pr-brand-600")!, tokens.get("--pr-surface")!);
    expect(ratio, `--pr-brand-600 on --pr-surface in ${block} is ${ratio.toFixed(2)}:1`)
      .toBeGreaterThanOrEqual(4.5);
  }
});

test("brand-500 is never used as a text colour", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(join(ROOT, "app"))) {
    const text = readFileSync(file, "utf8");
    // The value of a `color:` key, up to the next top-level comma or brace.
    // `borderColor:` and `backgroundColor:` do not match — the lookbehind
    // rejects a preceding letter, and they capitalise the C in any case.
    for (const match of text.matchAll(/(?<![A-Za-z])color:\s*[^,}\n;]*/g)) {
      if (match[0].includes("--pr-brand-500")) {
        offenders.push(file.slice(ROOT.length + 1).replace(/\\/g, "/"));
      }
    }
  }
  expect(
    [...new Set(offenders)],
    "brand-500 is 4.77:1 on white and 4.30:1 on a brand tint — use --pr-brand-600 for text",
  ).toEqual([]);
});

/*
 * Trap 2.
 *
 * This file used to carry a comment here explaining that six colour tokens were
 * never redefined for dark — the four semantics plus two gradients — and that
 * the gap was being left alone as pre-existing. That stopped being acceptable
 * when dark became the default theme: `success #218358` and its neighbours are
 * tuned for a white ground and read as mud on `#0f1117`, and `--pr-ink-900`
 * feeds `--pr-grad-primary`, so the primary gradient ran near-black on
 * near-black.
 *
 * This asserts over raw hex values only, because the `color-mix` tints and the
 * `var()`-built aliases re-resolve per theme on their own. The gradients are the
 * exception that proves it: re-resolving is precisely what broke them, since the
 * ramp inverts and they carry white text, so `.dark` restates them explicitly —
 * see the test below.
 */
test("every colour-bearing token is re-tuned for dark", () => {
  const light = hexTokens(":root {");
  const dark = hexTokens(".dark {");
  const missing = [...light.keys()].filter((token) => !dark.has(token));
  expect(missing, `these keep their light value on a dark ground:\n${missing.join("\n")}`)
    .toEqual([]);
});

/*
 * The bug that actually shipped during the retheme, and the reason to pin it.
 *
 * The brand ramp inverts between themes: `--pr-brand-500` is a deep teal in
 * light and a bright #5ed4d4 in dark. Anything pairing a brand *fill* with a
 * literal `white` foreground is therefore right in one theme and about 2:1 in
 * the other — which is how the login hero rendered as a pale wash with white
 * text, and how .pr-skip-link, the first control a keyboard user reaches,
 * became white on bright teal.
 *
 * `--pr-on-brand-500` and `--pr-on-brand-600` exist so call sites never write
 * that literal. This asserts they are actually worth using.
 */
test("brand fills and their foregrounds contrast in both themes", () => {
  for (const block of [":root {", ".dark {"]) {
    const tokens = hexTokens(block);
    for (const step of ["500", "600"] as const) {
      const fill = tokens.get(`--pr-brand-${step}`)!;
      const on = tokens.get(`--pr-on-brand-${step}`)!;
      const ratio = contrast(on, fill);
      expect(ratio, `--pr-on-brand-${step} on --pr-brand-${step} in ${block} is ${ratio.toFixed(2)}:1`)
        .toBeGreaterThanOrEqual(4.5);
    }
  }
});

/*
 * lib/tokens.ts calls itself a mirror of globals.css, and it is the file that
 * feeds recharts and Leaflet — the two places a CSS variable cannot reach.
 *
 * It had already drifted before anyone noticed: `radius` read 6/10/16/24 while
 * the stylesheet's scale was 6/8/10/12, so anything sized from these constants
 * did not line up with anything styled from the sheet. Nothing failed; it just
 * quietly looked wrong. The same class of drift is what left map markers
 * painting the previous brand after the retheme.
 *
 * Direction matters: every token the mirror declares must match the sheet, but
 * the sheet may hold tokens the mirror has no need for (`--pr-on-brand-500`,
 * `--pr-ink-900`, the gradient recipes). So this checks TS against CSS, never
 * the reverse.
 */
function camelToKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/** Flatten a colour object in lib/tokens.ts to `--pr-*` token names. */
function mirrorPalette(exportName: string): Map<string, string> {
  const src = readFileSync(join(ROOT, "lib", "tokens.ts"), "utf8");
  const start = src.indexOf(`export const ${exportName} = {`);
  expect(start, `no ${exportName} export in lib/tokens.ts`).toBeGreaterThan(-1);
  const body = src.slice(start, src.indexOf("} as const;", start));

  const out = new Map<string, string>();
  let group: string | null = null;

  for (const raw of body.split(/\r?\n/).slice(1)) {
    const line = raw.trimEnd();
    if (/^\s*\}/.test(line)) {
      group = null;
      continue;
    }

    // `accent: { 400: "#7A6DD4", 500: "#5B4BC4" },` — a group written on one line.
    const inline = line.match(/^\s*(\w+):\s*\{(.+)\},?\s*$/);
    if (inline) {
      for (const m of inline[2]!.matchAll(/(\w+):\s*"(#[0-9a-fA-F]{6})"/g)) {
        out.set(`--pr-${camelToKebab(inline[1]!)}-${m[1]}`, m[2]!.toLowerCase());
      }
      continue;
    }

    // `brand: {` — a group spanning lines.
    const open = line.match(/^\s*(\w+):\s*\{\s*$/);
    if (open) {
      group = camelToKebab(open[1]!);
      continue;
    }

    const leaf = line.match(/^\s*(\w+):\s*"(#[0-9a-fA-F]{6})"/);
    if (leaf) {
      const key = camelToKebab(leaf[1]!);
      out.set(group ? `--pr-${group}-${key}` : `--pr-${key}`, leaf[2]!.toLowerCase());
    }
  }
  return out;
}

test("lib/tokens.ts mirrors the stylesheet palette", () => {
  const pairs = [
    ["colors", ":root {"],
    ["darkColors", ".dark {"],
  ] as const;

  for (const [exportName, block] of pairs) {
    const css = hexTokens(block);
    const mirror = mirrorPalette(exportName);

    // Guards the parser itself: a silently-empty map would make this vacuous.
    expect(mirror.size, `${exportName} parsed as empty — the parser is out of step with the file`)
      .toBeGreaterThan(20);

    const wrong: string[] = [];
    for (const [token, value] of mirror) {
      const actual = css.get(token);
      if (actual === undefined) {
        wrong.push(`${token}: ${exportName} has ${value}, ${block} declares nothing`);
      } else if (actual !== value) {
        wrong.push(`${token}: ${exportName} has ${value}, ${block} has ${actual}`);
      }
    }
    expect(wrong, `lib/tokens.ts has drifted from globals.css:\n${wrong.join("\n")}`).toEqual([]);
  }
});

test("lib/tokens.ts mirrors the radius, duration and easing scales", () => {
  const src = readFileSync(join(ROOT, "lib", "tokens.ts"), "utf8");
  const css = readFileSync(join(ROOT, "app", "globals.css"), "utf8");
  const cssValue = (token: string) =>
    css.match(new RegExp(`${token}:\\s*([^;]+);`))?.[1]?.trim();
  const wrong: string[] = [];

  const sliceOf = (decl: string) => {
    const at = src.indexOf(decl);
    expect(at, `no ${decl} in lib/tokens.ts`).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("} as const;", at));
  };

  for (const m of sliceOf("export const radius = {").matchAll(/"?([a-z0-9]+)"?:\s*"(\d+px)"/g)) {
    const token = `--pr-radius-${m[1]}`;
    const actual = cssValue(token);
    if (actual !== m[2]) {
      wrong.push(`${token}: tokens.ts has ${m[2]}, globals.css has ${actual ?? "nothing"}`);
    }
  }

  for (const m of sliceOf("export const duration = {").matchAll(/(\w+):\s*(\d+),/g)) {
    const token = `--pr-dur-${m[1]}`;
    const actual = cssValue(token);
    if (actual !== `${m[2]}ms`) {
      wrong.push(`${token}: tokens.ts has ${m[2]}ms, globals.css has ${actual ?? "nothing"}`);
    }
  }

  // The curve lives in tokens.ts as control points and in the sheet as a string;
  // lib/animations.ts builds motion/react's array form from the same points, so
  // this one comparison covers all three consumers.
  const points = src.match(/easingPoints = \[([^\]]+)\]/)?.[1]?.replace(/\s+/g, " ").trim();
  expect(points, "easingPoints not found in lib/tokens.ts").toBeTruthy();
  const expected = `cubic-bezier(${points})`;
  const actualEase = cssValue("--pr-ease");
  if (actualEase !== expected) {
    wrong.push(`--pr-ease: tokens.ts implies ${expected}, globals.css has ${actualEase ?? "nothing"}`);
  }

  expect(wrong, `scales have drifted:\n${wrong.join("\n")}`).toEqual([]);
});
