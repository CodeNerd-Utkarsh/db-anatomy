// @vitest-environment jsdom
// Accessibility (issue #37): NFR-A11Y. The real App, rendered in jsdom, with every fetch
// answered by the real Hono app in-process, then checked with axe-core on the main screens.
// jsdom can't compute colours, so colour contrast is covered by test/tokens.test.js instead.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axe from 'axe-core';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { createStore } from '../server/storage/files.js';
import App from '../web/src/App.jsx';

/** @type {string} */
let dir;
/** @type {import('react-dom/client').Root} */
let root;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Let fetches and React settle. */
async function settle(ms = 150) {
  for (let i = 0; i < 4; i++) await act(() => sleep(ms / 4));
}

async function audit() {
  const { violations } = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } }, // see the header comment
  });
  return violations.map(
    (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.html.slice(0, 120)).join(' | ')})`,
  );
}

const button = (text) =>
  /** @type {HTMLElement} */ (
    [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))
  );
const click = async (el) => {
  await act(() => el.click());
  await settle();
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'db-anatomy-a11y-'));
  await createStore(dir).seedIfEmpty();
  const api = createApp({ dataDir: dir });
  // The page's relative fetches go straight to the server app.
  globalThis.fetch = /** @type {any} */ ((url, init) => api.request(String(url), init));
  window.matchMedia ??= /** @type {any} */ (
    (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })
  );
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  localStorage.clear();
  document.documentElement.lang = 'en';
  document.title = 'DB Anatomy';
  document.body.innerHTML = '<div id="root"></div>'; // as in web/index.html
  root = createRoot(/** @type {HTMLElement} */ (document.getElementById('root')));
  await act(() => root.render(createElement(App)));
  await settle(300);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('axe finds no violations', () => {
  it('Explore, before anything is picked', async () => {
    expect(document.querySelector('.topbar')).toBeTruthy();
    expect(await audit()).toEqual([]);
  });

  it('Explore, with a table open and a query run', async () => {
    await click(
      button('▸ library') ??
        [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('library')),
    );
    const table = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('members'));
    if (table) await click(table);
    const run = button('Run');
    if (run && !run.hasAttribute('disabled')) await click(run);
    expect(document.querySelector('.results table')).toBeTruthy();
    expect(await audit()).toEqual([]);
  });

  it('Learn, with a step run and checked', async () => {
    await click(button('Learn'));
    await settle(300);
    await click(button('Run'));
    await settle(300);
    expect(document.querySelector('.lesson-check')).toBeTruthy();
    expect(await audit()).toEqual([]);
  });

  it('Compare, with a scenario run', async () => {
    await click(button('Compare'));
    await settle(300);
    expect(document.querySelector('.compare, .compare-view, [class*=compare]')).toBeTruthy();
    expect(await audit()).toEqual([]);
  });

  it('the shortcut cheat-sheet', async () => {
    await click(/** @type {HTMLElement} */ (document.querySelector('[aria-label="Keyboard shortcuts"]')));
    expect(document.querySelector('dialog[open]')).toBeTruthy();
    expect(await audit()).toEqual([]);
    await act(() => /** @type {HTMLDialogElement} */ (document.querySelector('dialog[open]')).close());
  });

  it('the New database dialog', async () => {
    await click(button('Explore'));
    await click(button('New…'));
    expect(document.querySelector('dialog[open] h2')?.textContent).toBe('New database');
    expect(await audit()).toEqual([]);
    await act(() => /** @type {HTMLDialogElement} */ (document.querySelector('dialog[open]')).close());
    await settle();
  });

  it('the Open file dialog', async () => {
    await click(button('Explore'));
    await click(button('Open file'));
    expect(document.querySelector('dialog[open]')).toBeTruthy();
    expect(await audit()).toEqual([]);
  });
});

describe('states (FR-UI-6): no blank or endless screens', () => {
  it('with the server down, the Explorer says so and offers Retry', async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = /** @type {any} */ (() => Promise.reject(new TypeError('Failed to fetch')));
    await act(() => root.unmount()); // the first app, so only one is listening
    document.body.innerHTML = '<div id="offline"></div>';
    const offline = createRoot(/** @type {HTMLElement} */ (document.getElementById('offline')));
    localStorage.setItem('mode', JSON.stringify('explore'));
    await act(() => offline.render(createElement(App)));
    await settle();
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/Can’t reach the server/);
    expect(document.body.textContent).not.toMatch(/Loading…/);
    expect(await audit()).toEqual([]);
    globalThis.fetch = saved;
    await click(button('Retry'));
    expect(document.querySelector('[role=alert]')).toBe(null);
    expect(document.body.textContent).toMatch(/library/);
    await act(() => offline.unmount());
  });
});
