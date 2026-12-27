#!/usr/bin/env node
/**
 * Smoke test: boots the Vite dev server (HMR off, so edits elsewhere never reload a page
 * mid-run), opens every lesson (or the ones given with --lesson id1,id2) in headless Chromium,
 * walks through all steps, wiggles every slider, toggles selects/checkboxes, clicks every
 * button once, drags on the first canvas, then checks that every declared task can be solved
 * through its 「看解答」 button, answers the quiz, and reports console/page errors.
 *
 *   node scripts/smoke.mjs                        # all lessons that have an index.ts
 *   node scripts/smoke.mjs --lesson ch03-01-x     # one or more lessons (comma separated)
 *   node scripts/smoke.mjs --dev all              # toolkit gallery demos (or --dev name1,name2)
 *   node scripts/smoke.mjs --pages all            # static pages: home, glossary, reference
 *   node scripts/smoke.mjs --screens out/dir      # save a final screenshot per lesson
 *   node scripts/smoke.mjs --screens d --step-shots  # also the first view of every step, and the
 *                                                    # view after its tasks were solved (-solved)
 *   node scripts/smoke.mjs --dark --mobile        # dark theme and/or a 390 px wide viewport
 *   node scripts/smoke.mjs --no-fuzz              # skip the random clicking, only steps/tasks/quiz
 *   node scripts/smoke.mjs --json                 # machine-readable summary on stdout
 *
 * Screenshots are taken with the viewport stretched to the page height, so the sticky sidebar
 * and simulation pane appear where a reader would see them (no full-page stitching artefacts).
 * Requires Playwright + Chromium to be resolvable from this directory (pre-installed in the
 * cloud environment; locally run `npm i -D playwright && npx playwright install chromium`).
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? (argv[i + 1] ?? true) : def; };
const only = opt('lesson', null);
const devArg = opt('dev', null);
const pagesArg = opt('pages', null);
const screens = opt('screens', null);
const asJson = argv.includes('--json');
const stepShots = argv.includes('--step-shots');
const noFuzz = argv.includes('--no-fuzz');
const settle = Number(opt('settle', 500));
const solveTimeout = Number(opt('solve-timeout', 6000));
const dark = argv.includes('--dark');
const mobile = argv.includes('--mobile');
const suffix = `${dark ? '-dark' : ''}${mobile ? '-mobile' : ''}`;

const root = path.resolve(new URL('..', import.meta.url).pathname);
const port = 5300 + Math.floor(Math.random() * 600);
const server = await createServer({
  root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error',
  server: { port, strictPort: false, host: '127.0.0.1', hmr: false },
});
await server.listen();
const base = server.resolvedUrls.local[0];

const launchOpts = { args: ['--no-sandbox'] };
if (process.env.PW_CHROMIUM_PATH) launchOpts.executablePath = process.env.PW_CHROMIUM_PATH;
const browser = await chromium.launch(launchOpts);
const viewport = mobile ? { width: 390, height: 900 } : { width: 1400, height: 950 };
const page = await browser.newPage({ viewport });
if (dark) await page.addInitScript(() => { try { localStorage.setItem('falab.theme', 'dark'); } catch {} });

const errors = [];
const benign = /favicon|ERR_BLOCKED_BY_CLIENT|Download the React DevTools/i;
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' && !benign.test(t)) errors.push(`console: ${t}`);
  // The shell warns about undeclared or duplicate task ids: treat those as failures too.
  if (m.type() === 'warning' && /\[falab\]/.test(t)) errors.push(`warning: ${t}`);
});

/** Screenshot with the viewport stretched to the page height (optionally clipped to a selector). */
async function tallShot(file, clipSelector, maxClipHeight = 1700) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: viewport.width, height: Math.min(Math.max(h, viewport.height), 7000) });
  await page.waitForTimeout(250);
  let clip;
  if (clipSelector) {
    const box = await page.locator(clipSelector).first().boundingBox().catch(() => null);
    if (box) clip = { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: Math.min(viewport.width, box.width + 16), height: Math.min(box.height + 16, maxClipHeight) };
  }
  await page.screenshot({ path: file, clip, timeout: 90000 });
  await page.setViewportSize(viewport);
  await page.waitForTimeout(100);
}

/** Random-ish interaction with everything inside the simulation host. */
async function fuzz(r) {
  r.sliders = await page.evaluate(async () => {
    const inputs = [...document.querySelectorAll('.sim-host input[type="range"]')];
    const fire = (inp, v) => { inp.value = String(v); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); };
    for (const inp of inputs) {
      const orig = inp.value;
      fire(inp, inp.max); await new Promise((res) => setTimeout(res, 30));
      fire(inp, inp.min); await new Promise((res) => setTimeout(res, 30));
      fire(inp, orig); await new Promise((res) => setTimeout(res, 30));
    }
    return inputs.length;
  });
  await page.evaluate(async () => {
    for (const sel of document.querySelectorAll('.sim-host select')) {
      const orig = sel.value;
      for (const o of sel.options) { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((res) => setTimeout(res, 40)); }
      sel.value = orig; sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const cb of document.querySelectorAll('.sim-host input[type="checkbox"]')) {
      cb.click(); await new Promise((res) => setTimeout(res, 40)); cb.click();
    }
  });
  const buttons = page.locator('.sim-host button');
  r.buttons = await buttons.count();
  for (let k = 0; k < r.buttons; k++) {
    const b = buttons.nth(k);
    if (await b.isVisible().catch(() => false)) { await b.click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(100); }
  }
  await page.waitForTimeout(300);
  // Drag on the first canvas / svg to exercise pointer handlers.
  const surface = page.locator('.sim-host canvas, .sim-host svg.fa-surface').first();
  if (await surface.count()) {
    const box = await surface.boundingBox();
    if (box) {
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 40, cy - 30, { steps: 5 }); await page.mouse.up();
    }
  }
}

await page.goto(base, { waitUntil: 'load' });
await page.waitForFunction(() => !!window.__FALAB__, null, { timeout: 60000 });
const lab = await page.evaluate(() => window.__FALAB__);
if (screens) fs.mkdirSync(screens, { recursive: true });
const results = [];
const exit = async (code) => { await browser.close(); await server.close(); process.exit(code); };

// ---------------------------------------------------------------- static pages
if (pagesArg) {
  const routes = { home: '#/', glossary: '#/glossary', reference: '#/reference' };
  const names = pagesArg === true || pagesArg === 'all' ? Object.keys(routes) : String(pagesArg).split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) {
    errors.length = 0;
    const r = { id: `page/${name}`, ok: false, sliders: 0, buttons: 0, errors: [], ms: 0 };
    const t0 = Date.now();
    try {
      if (!routes[name]) throw new Error(`unknown page "${name}" (known: ${Object.keys(routes).join(', ')})`);
      await page.goto(`${base}${routes[name]}`, { waitUntil: 'load' });
      await page.waitForSelector('.content h1', { timeout: 30000 });
      await page.waitForTimeout(settle);
      if (name === 'glossary') {
        // Every glossary term used on the page must open a popover.
        const term = page.locator('.content .term').first();
        if (await term.count()) { await term.click(); await page.waitForSelector('.term-pop', { timeout: 3000 }); await page.keyboard.press('Escape'); }
      }
      if (screens) await tallShot(path.join(screens, `page-${name}${suffix}.png`));
    } catch (e) { errors.push(`exception: ${e.message.split('\n')[0]}`); }
    r.errors = [...new Set(errors)];
    r.ok = r.errors.length === 0;
    r.ms = Date.now() - t0;
    results.push(r);
    if (!asJson) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id} (${r.ms} ms)`);
    if (!asJson) for (const e of r.errors) console.log(`      ↳ ${e}`);
  }
} else if (devArg) {
  const names = devArg === true || devArg === 'all' ? lab.demos : String(devArg).split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !lab.demos.includes(n));
  if (unknown.length) { console.error(`Unknown demo(s): ${unknown.join(', ')}\nKnown: ${lab.demos.join(', ')}`); await exit(2); }
  for (const name of names) {
    errors.length = 0;
    const r = { id: `dev/${name}`, ok: false, sliders: 0, buttons: 0, errors: [], ms: 0 };
    const t0 = Date.now();
    try {
      await page.goto(`${base}#/dev/${name}`, { waitUntil: 'load' });
      await page.waitForSelector(`[data-dev-ready="${name}"]`, { timeout: 60000 });
      await page.waitForTimeout(settle);
      if (await page.evaluate(() => document.querySelector('.sim-host').classList.contains('error'))) errors.push('sim-host error');
      if (screens) await tallShot(path.join(screens, `dev-${name}${suffix}.png`), '.dev-page');
      if (!noFuzz) await fuzz(r);
      if (screens) await tallShot(path.join(screens, `dev-${name}-after${suffix}.png`), '.dev-page');
    } catch (e) { errors.push(`exception: ${e.message.split('\n')[0]}`); }
    r.errors = [...new Set(errors)];
    r.ok = r.errors.length === 0;
    r.ms = Date.now() - t0;
    results.push(r);
    if (!asJson) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id}  sliders=${r.sliders} buttons=${r.buttons} (${r.ms} ms)`);
    if (!asJson) for (const e of r.errors) console.log(`      ↳ ${e}`);
  }
} else {
  // -------------------------------------------------------------- lessons
  const all = lab.lessons;
  const known = all.map((l) => l.id);
  let ids;
  if (only) {
    ids = String(only).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = ids.filter((id) => !known.includes(id));
    if (unknown.length) { console.error(`Unknown lesson id(s): ${unknown.join(', ')}\nKnown: ${known.join(', ')}`); await exit(2); }
  } else {
    ids = all.filter((l) => l.hasIndex !== false).map((l) => l.id);
    const skipped = all.filter((l) => l.hasIndex === false).map((l) => l.id);
    if (skipped.length && !asJson) console.log(`Skipping lessons without index.ts: ${skipped.join(', ')}`);
  }

  for (const id of ids) {
    errors.length = 0;
    const r = { id, ok: false, steps: 0, surfaces: 0, sliders: 0, buttons: 0, tasks: 0, solved: 0, quiz: 0, errors: [], ms: 0 };
    const t0 = Date.now();
    try {
      await page.goto(`${base}#/lesson/${id}`, { waitUntil: 'load' });
      await page.waitForSelector(`[data-lesson-ready="${id}"]`, { timeout: 60000 });
      await page.waitForTimeout(settle);
      const info = await page.evaluate(() => {
        const host = document.querySelector('.sim-host');
        return { surfaces: host.querySelectorAll('canvas, svg').length, children: host.children.length, hasError: host.classList.contains('error'), text: host.textContent.slice(0, 300) };
      });
      r.surfaces = info.surfaces;
      if (info.hasError) errors.push(`sim-host error: ${info.text}`);
      if (!info.children) errors.push('sim-host is empty');
      r.steps = await page.locator('.stepper-bar .dot').count();
      const dot = (k) => page.locator('.stepper-bar .dot').nth(k);
      // Optional: first view of every step (before any interaction), clipped to the lesson grid.
      if (screens && stepShots) {
        for (let k = 0; k < r.steps; k++) {
          await dot(k).click();
          await page.waitForTimeout(Math.max(400, settle));
          await tallShot(path.join(screens, `${id}-s${k + 1}${suffix}.png`), '.lesson-grid');
        }
        await dot(0).click();
        await page.waitForTimeout(150);
      }
      // Walk through every step via the primary button.
      for (let k = 1; k < r.steps; k++) {
        await page.locator('.stepper-nav .btn.primary').click();
        await page.waitForTimeout(150);
      }
      if (!noFuzz) await fuzz(r);
      // Tasks: start from a clean slate, then every task must complete through its solve button.
      const redo = page.locator('.lesson-foot button', { hasText: '重做本課任務' });
      if (await redo.count()) { await redo.click(); await page.waitForTimeout(300); }
      for (let k = 0; k < r.steps; k++) {
        await dot(k).click();
        await page.waitForTimeout(200);
        const items = page.locator('.task-box .task-item');
        const n = await items.count();
        for (let j = 0; j < n; j++) {
          r.tasks++;
          const taskId = await items.nth(j).getAttribute('data-task');
          const solve = page.locator(`.task-item[data-task="${taskId}"] .task-solve`);
          if (!(await solve.count())) { errors.push(`task "${taskId}" (step ${k + 1}) has no solve button: the lesson handle lacks solveTask()`); continue; }
          await solve.click();
          try {
            await page.waitForSelector(`.task-item.done[data-task="${taskId}"]`, { timeout: solveTimeout });
            r.solved++;
          } catch { errors.push(`task "${taskId}" (step ${k + 1}) was not completed by solveTask() within ${solveTimeout} ms`); }
        }
        if (n && screens && stepShots) {
          await page.waitForTimeout(300);
          await tallShot(path.join(screens, `${id}-s${k + 1}-solved${suffix}.png`), '.lesson-grid');
        }
      }
      // Quiz: answer every question with its first option.
      const qs = page.locator('.quiz-q');
      r.quiz = await qs.count();
      for (let k = 0; k < r.quiz; k++) await qs.nth(k).locator('.quiz-opt').first().click();
      await page.waitForTimeout(300);
      if (screens) await tallShot(path.join(screens, `${id}${suffix}.png`));
    } catch (e) {
      errors.push(`exception: ${e.message.split('\n')[0]}`);
    }
    r.errors = [...new Set(errors)];
    r.ok = r.errors.length === 0;
    r.ms = Date.now() - t0;
    results.push(r);
    if (!asJson) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${id}  steps=${r.steps} surfaces=${r.surfaces} sliders=${r.sliders} buttons=${r.buttons} tasks=${r.solved}/${r.tasks} quiz=${r.quiz} (${r.ms} ms)`);
    if (!asJson) for (const e of r.errors) console.log(`      ↳ ${e}`);
  }
}

const failed = results.filter((r) => !r.ok);
if (asJson) console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
else console.log(`\n${results.length - failed.length}/${results.length} passed.`);
await exit(failed.length ? 1 : 0);
