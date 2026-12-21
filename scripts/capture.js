// Screenshots and a GIF for the README (issue #38).
//
//   npm run dev        # in one terminal: the app on 127.0.0.1:5173
//   npm run capture    # in another: writes docs/images/*.png and *.gif
//
// Drives a headless Chrome over the DevTools protocol, with a throwaway profile, so your own
// browser is untouched. It only reads: Explore runs SELECTs and finds; lessons and Compare run in
// their own sandboxes. Set CHROME_PATH if Chrome isn't in the usual place.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';

const { GIFEncoder, quantize, applyPalette } = gifenc;
const APP = process.env.APP_URL ?? 'http://127.0.0.1:5173/';
const OUT = join(import.meta.dirname, '..', 'docs', 'images');
const CHROME =
  process.env.CHROME_PATH ??
  {
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  }[process.platform] ??
  'google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── A minimal DevTools protocol client ────────────────────────────────────────

async function launch() {
  const profile = await mkdtemp(join(tmpdir(), 'db-anatomy-capture-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ]);
  const url = await new Promise((resolve, reject) => {
    let err = '';
    chrome.stderr.on('data', (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    chrome.on('exit', (code) => reject(new Error(`Chrome exited (${code}): ${err.slice(0, 400)}`)));
  });
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(`${w.method}: ${msg.error.message}`));
    else w.resolve(msg.result);
  });
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject, method });
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  const close = async () => {
    ws.close();
    chrome.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true });
  };
  return { send, close };
}

async function openPage(send, width, height) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await page('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });

  /** Run an expression (or an async IIFE body) in the page and return its value. */
  const js = async (expression) => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const png = async () =>
    Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  return { page, js, png };
}

// ── Page helpers, run inside the app ──────────────────────────────────────────

const HELPERS = `
  window.cap = {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async until(test, ms = 5000) {
      for (let t = 0; t < ms; t += 50) { if (test()) return true; await cap.sleep(50); }
      throw new Error('timed out waiting for ' + test);
    },
    button: (text) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().includes(text)),
    async click(text) { await cap.until(() => cap.button(text)); cap.button(text).click(); await cap.sleep(400); },
    key(key, extra = {}) { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra })); },
    async query(text) {
      const box = document.querySelector('.editor-input');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await cap.sleep(150);
      await cap.click('Run');
      await cap.sleep(800);
      document.activeElement?.blur();
    },
  };
`;

/** Load the app with some saved settings (theme, mode, lesson place…). */
async function load(js, page, settings) {
  await page('Page.enable');
  await page('Page.navigate', { url: APP });
  await sleep(800);
  await js(
    `localStorage.clear(); ${Object.entries(settings)
      .map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(JSON.stringify(v))});`)
      .join(' ')}`,
  );
  await page('Page.reload');
  await sleep(1200);
  await js(HELPERS);
}

// ── GIF ───────────────────────────────────────────────────────────────────────

function gif(frames, delays) {
  const out = GIFEncoder();
  frames.forEach((buffer, i) => {
    const { data, width, height } = PNG.sync.read(buffer);
    const palette = quantize(data, 256);
    out.writeFrame(applyPalette(data, palette), width, height, { palette, delay: delays[i] });
  });
  out.finish();
  return Buffer.from(out.bytes());
}

// ── The scenes ────────────────────────────────────────────────────────────────

async function main() {
  await fetch(APP).catch(() => {
    throw new Error(`The app isn't running at ${APP}: start it with npm run dev first.`);
  });
  await mkdir(OUT, { recursive: true });
  const { send, close } = await launch();
  const saved = [];
  const save = async (name, bytes) => {
    await writeFile(join(OUT, name), bytes);
    saved.push(`${name} (${Math.round(bytes.length / 1024)} KB)`);
  };

  try {
    const { page, js, png } = await openPage(send, 1440, 900);

    // 1. Explore: a join, with its plan.
    await load(js, page, { theme: 'dark', mode: 'explore', 'layout.rightPanel': 560 });
    await js(`(async () => {
      await cap.click('library.xlsx');
      await cap.query("SELECT b.title, m.name, l.due\\nFROM loans l\\nJOIN books b ON b.id = l.book_id\\nJOIN members m ON m.id = l.member_id\\nWHERE l.member_id = 4");
      cap.key('2');
      await cap.sleep(400);
    })()`);
    await save('explore-plan.png', await png());

    // 2. The index race: seek vs scan, played to the end.
    await js(`(async () => {
      await cap.query('SELECT title FROM books WHERE year BETWEEN 2010 AND 2012');
      cap.key('3');
      await cap.click('Play the race');
      await cap.sleep(4000);
    })()`);
    await save('index-race.png', await png());

    // 3. The light theme: a workbook's ER diagram, with crow's-foot relationships.
    await load(js, page, { theme: 'light', mode: 'explore' });
    await js(`(async () => {
      await cap.click('library.xlsx');
      await cap.until(() => document.querySelector('svg .er-link, svg path'));
      await cap.sleep(600);
    })()`);
    await save('er-diagram-light.png', await png());

    // 4. Learn: a lesson step, run and checked.
    await load(js, page, {
      theme: 'dark',
      mode: 'learn',
      'lesson.place': { id: '02-scans-and-indexes', step: 5 },
    });
    await js(`(async () => {
      await cap.until(() => document.querySelector('.lesson-step'));
      await cap.click('Run');
      await cap.sleep(800);
      cap.key('3');
      await cap.sleep(600);
    })()`);
    await save('learn.png', await png());

    // 5. Compare: one scenario both ways.
    await load(js, page, { theme: 'dark', mode: 'compare' });
    await js(
      `cap.until(() => document.querySelector('.compare-main:not([aria-busy=true])')).then(() => cap.sleep(600))`,
    );
    await save('compare.png', await png());

    // 6. The trace GIF: a scan, stepped row by row.
    const small = await openPage(send, 1280, 760);
    await load(small.js, small.page, { theme: 'dark', mode: 'explore', 'layout.rightPanel': 440 });
    await small.js(`(async () => {
      await cap.click('library.xlsx');
      await cap.query("SELECT name, city FROM members\\nWHERE city = 'Eastvale'\\nLIMIT 3");
      cap.key('1');
      await cap.sleep(400);
    })()`);
    const frames = [await small.png()];
    const delays = [1200];
    for (let i = 0; i < 22; i++) {
      await small.js(`cap.key(']')`);
      await sleep(250);
      frames.push(await small.png());
      delays.push(i === 21 ? 2500 : 450);
    }
    await save('trace.gif', gif(frames, delays));
  } finally {
    await close();
  }
  console.log(`Saved in docs/images:\n  ${saved.join('\n  ')}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
