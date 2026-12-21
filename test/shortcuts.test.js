// Keyboard shortcuts and the cheat-sheet (issue #36): FR-UI-5.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHORTCUTS, isTyping, matchShortcut } from '../web/src/shortcuts.js';

const el = (tagName, extra = {}) => ({ tagName, isContentEditable: false, ...extra });
const press = (key, extra = {}) =>
  /** @type {any} */ ({
    key,
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    defaultPrevented: false,
    target: el('BODY'),
    ...extra,
  });

describe('matchShortcut', () => {
  it('single keys, away from text fields', () => {
    expect(matchShortcut(press('1'))).toBe('tab-trace');
    expect(matchShortcut(press(']'))).toBe('step');
    expect(matchShortcut(press('['))).toBe('step-back');
    expect(matchShortcut(press('p'))).toBe('play');
    expect(matchShortcut(press('t'))).toBe('theme');
    expect(matchShortcut(press('f'))).toBe('present');
    expect(matchShortcut(press('?', { shiftKey: true }))).toBe('help');
    expect(matchShortcut(press('Escape'))).toBe('exit');
    expect(matchShortcut(press('x'))).toBe(null);
  });

  it('single keys type as text in the editor and in inputs', () => {
    expect(matchShortcut(press('1', { target: el('TEXTAREA') }))).toBe(null);
    expect(matchShortcut(press('t', { target: el('INPUT', { type: 'text' }) }))).toBe(null);
    expect(matchShortcut(press('t', { target: el('DIV', { isContentEditable: true }) }))).toBe(null);
    // …but not on buttons or checkboxes
    expect(matchShortcut(press('t', { target: el('BUTTON') }))).toBe('theme');
    expect(matchShortcut(press('t', { target: el('INPUT', { type: 'checkbox' }) }))).toBe('theme');
  });

  it('modifier combinations work everywhere, by physical key', () => {
    const alt2 = press('™', { altKey: true, code: 'Digit2', target: el('TEXTAREA') });
    expect(matchShortcut(alt2)).toBe('mode-learn');
    expect(matchShortcut(press('t', { metaKey: true }))).toBe(null); // ⌘T stays the browser's
    expect(matchShortcut(press('1', { ctrlKey: true }))).toBe(null);
  });

  it('ignores held-down repeats and keys already handled', () => {
    expect(matchShortcut(press(']', { repeat: true }))).toBe(null);
    expect(matchShortcut(press(']', { defaultPrevented: true }))).toBe(null);
  });

  it('isTyping', () => {
    expect(isTyping(null)).toBe(false);
    expect(isTyping(el('SELECT'))).toBe(true);
    expect(isTyping(el('INPUT', { type: 'search' }))).toBe(true);
    expect(isTyping(el('INPUT', { type: 'range' }))).toBe(false);
  });
});

describe('the cheat-sheet lists only shortcuts that do something', () => {
  const sources = [
    'web/src/App.jsx',
    'web/src/components/RightPanel.jsx',
    'web/src/components/EditorPane.jsx',
  ]
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');

  it('ids are unique, and every entry has keys and a label', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    for (const s of SHORTCUTS) {
      expect(s.keys.length, s.id).toBeGreaterThan(0);
      expect(s.label, s.id).not.toBe('');
    }
  });

  it('every shortcut with a matcher has a handler in App or RightPanel', () => {
    for (const s of SHORTCUTS.filter((x) => x.match)) {
      const quoted = new RegExp(`(['"]${s.id}['"]|\\b${s.id}):`);
      expect(quoted.test(sources), `${s.id} is handled`).toBe(true);
    }
  });

  it('the editor-only ones are really in the editor', () => {
    expect(sources).toMatch(/event\.key === 'Enter' && \(event\.metaKey \|\| event\.ctrlKey\)/);
    expect(sources).toMatch(/event\.key === ' ' && event\.ctrlKey/);
  });
});
