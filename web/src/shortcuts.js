// Keyboard shortcuts (FR-UI-5): one table, used by the handlers and by the cheat-sheet, so the
// sheet can never list a key that doesn't work (or miss one that does).
//
// Single keys (1, [, t…) only fire when you're not typing: in the editor or any text field they
// type as usual. Combinations with ⌘/Ctrl or Alt work everywhere.

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
export const MOD = MAC ? '⌘' : 'Ctrl';
const ALT = MAC ? '⌥' : 'Alt';

/**
 * @typedef {{ id: string, group: string, keys: string[], label: string,
 *             match?: (e: KeyboardEvent) => boolean }} Shortcut
 *   keys: how the sheet shows it; match: when it fires (none: handled where it's shown, e.g. the editor)
 */

const plain = (e) => !e.ctrlKey && !e.metaKey && !e.altKey;
const key = (k) => (e) => plain(e) && e.key === k;
// Alt+digit by physical key: on a Mac, ⌥1 types "¡", so e.key won't do.
const altDigit = (n) => (e) => e.altKey && !e.ctrlKey && !e.metaKey && e.code === `Digit${n}`;

/** @type {Shortcut[]} */
export const SHORTCUTS = [
  { id: 'run', group: 'Query', keys: [MOD, 'Enter'], label: 'Run the query (in the editor)' },
  { id: 'complete', group: 'Query', keys: ['Ctrl', 'Space'], label: 'Suggest names (in the editor)' },
  { id: 'focus-editor', group: 'Query', keys: ['/'], label: 'Jump to the editor', match: key('/') },

  { id: 'step-back', group: 'Trace', keys: ['['], label: 'Step back', match: key('[') },
  { id: 'step', group: 'Trace', keys: [']'], label: 'Step forward', match: key(']') },
  { id: 'play', group: 'Trace', keys: ['P'], label: 'Play or pause', match: key('p') },
  { id: 'restart', group: 'Trace', keys: ['0'], label: 'Back to the start', match: key('0') },

  { id: 'tab-trace', group: 'Panels', keys: ['1'], label: 'Trace tab', match: key('1') },
  { id: 'tab-plan', group: 'Panels', keys: ['2'], label: 'Plan tab', match: key('2') },
  { id: 'tab-index', group: 'Panels', keys: ['3'], label: 'Index tab', match: key('3') },
  { id: 'tab-txn', group: 'Panels', keys: ['4'], label: 'Transaction tab', match: key('4') },
  { id: 'mode-explore', group: 'Panels', keys: [ALT, '1'], label: 'Explore mode', match: altDigit(1) },
  { id: 'mode-learn', group: 'Panels', keys: [ALT, '2'], label: 'Learn mode', match: altDigit(2) },
  { id: 'mode-compare', group: 'Panels', keys: [ALT, '3'], label: 'Compare mode', match: altDigit(3) },

  { id: 'theme', group: 'View', keys: ['T'], label: 'Light or dark theme', match: key('t') },
  { id: 'present', group: 'View', keys: ['F'], label: 'Presentation mode on or off', match: key('f') },
  { id: 'exit', group: 'View', keys: ['Esc'], label: 'Leave presentation mode', match: key('Escape') },
  {
    id: 'help',
    group: 'View',
    keys: ['?'],
    label: 'This list of shortcuts',
    match: (e) => !e.ctrlKey && !e.metaKey && e.key === '?',
  },
];

/** Is focus somewhere that takes typing? Then single keys are text, not shortcuts. */
export function isTyping(target) {
  const el = /** @type {HTMLElement | null} */ (target);
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = /** @type {HTMLInputElement} */ (el).type;
  return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file'].includes(type);
}

/**
 * Which shortcut a key press is, if any.
 * @param {KeyboardEvent} e
 * @returns {string | null}
 */
export function matchShortcut(e) {
  if (e.defaultPrevented || e.repeat) return null;
  const typing = isTyping(e.target);
  for (const s of SHORTCUTS) {
    if (!s.match?.(e)) continue;
    if (typing && plain(e)) return null; // a single key while typing is just typing
    return s.id;
  }
  return null;
}
