// WCAG AA contrast check for the colour tokens (issue #3, NFR-UI).
// Reads web/src/styles/tokens.css, so the test always matches what the app uses.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../web/src/styles/tokens.css', import.meta.url), 'utf8');

/** Collect `--color-name: #hex` pairs from the CSS block that starts with `selector`. */
function colorsIn(selector) {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries(
    [...block.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]),
  );
}

// Relative luminance and contrast ratio, as defined by WCAG 2.1.
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [text, background] pairs the UI actually uses. AA needs 4.5:1 for normal text.
const backgrounds = ['canvas', 'bg', 'surface', 'surface-raised'];
const texts = ['text', 'text-muted', 'accent', 'success', 'warning', 'danger', 'relational', 'document'];
const pairs = [
  ...texts.flatMap((t) => backgrounds.map((b) => [t, b])),
  ['accent-text', 'accent'],
  ['accent-text', 'accent-strong'],
];

describe.each([
  ['light', ":root,\n[data-theme='light']"],
  ['dark', "[data-theme='dark']"],
])('%s theme', (_name, selector) => {
  const colors = colorsIn(selector);

  it.each(pairs)('%s on %s meets AA (4.5:1)', (text, background) => {
    expect(contrast(colors[text], colors[background])).toBeGreaterThanOrEqual(4.5);
  });
});
