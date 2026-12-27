/**
 * Helper for hand-driven lesson checks: open a lesson in headless Chromium and operate it the
 * way a learner would (real clicks, no 「看解答」), to prove that task detection works.
 *
 *   // my-check.mjs (anywhere, e.g. in a scratch directory)
 *   import { openLesson } from '/abs/path/to/factory-automation-lab/scripts/drive.mjs';
 *   const t = await openLesson('ch00-01-how-to-use');
 *   await t.gotoStep(2);                                  // 1-based step number
 *   await t.connect('G1.L+', 'S1.13');                    // wiring bench: click two terminals
 *   await t.hold('[data-id="S1"] [data-hot="act"]', 400); // press and hold a hotspot
 *   console.log(await t.isDone('light-lamp'));
 *   await t.shot('/tmp/…/after.png');
 *   await t.close();                                      // prints console errors, if any
 *
 * Options: `{ mobile: true, dark: true }`. `t.page` is the Playwright page for anything else.
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(new URL('..', import.meta.url).pathname);

export async function openLesson(lessonId, opts = {}) {
  const server = await createServer({
    root, configFile: path.join(root, 'vite.config.ts'), logLevel: 'error',
    // 7000-7899: clear of the ports Chromium refuses to open (6000, 6566, 6665-6669, 6679, 6697).
    server: { port: 7000 + Math.floor(Math.random() * 900), strictPort: false, host: '127.0.0.1', hmr: false },
  });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const launchOpts = { args: ['--no-sandbox'] };
  if (process.env.PW_CHROMIUM_PATH) launchOpts.executablePath = process.env.PW_CHROMIUM_PATH;
  const browser = await chromium.launch(launchOpts);
  const viewport = opts.mobile ? { width: 420, height: 900 } : { width: 1400, height: 950 };
  const page = await browser.newPage({ viewport });
  if (opts.dark) await page.addInitScript(() => { try { localStorage.setItem('falab.theme', 'dark'); } catch {} });

  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' && !/favicon/i.test(t)) errors.push(`console: ${t}`);
    if (m.type() === 'warning' && /\[falab\]/.test(t)) errors.push(`warning: ${t}`);
  });

  await page.goto(`${base}#/lesson/${lessonId}`);
  await page.waitForSelector('.lesson-page .stepper');
  await page.waitForTimeout(400);

  const stepCount = async () => page.locator('.stepper-bar .dot').count();
  const currentStep = async () => (await page.locator('.stepper-bar .dot').evaluateAll((dots) => dots.findIndex((d) => d.classList.contains('current')))) + 1;
  const screenPoint = (selector, index, fraction) => page.evaluate(([sel, i, f]) => {
    // A point on the i-th matching SVG path (curved wires are not hit at their bounding-box centre).
    const g = document.querySelectorAll(sel)[i];
    const p = g?.matches('path') ? g : g?.querySelector('path');
    if (!p) return null;
    const pt = p.getPointAtLength(p.getTotalLength() * f);
    const m = p.getScreenCTM();
    return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
  }, [selector, index, fraction]);

  const t = {
    page, base, errors,
    /** Task ids of this lesson that are ticked. */
    async tasksDone() {
      return page.evaluate((id) => Object.keys(JSON.parse(localStorage.getItem('falab.progress.v1') ?? '{}').tasks?.[id] ?? {}), lessonId);
    },
    async isDone(taskId) { return (await t.tasksDone()).includes(taskId); },
    stepCount, currentStep,
    /** Go to step n (1-based) with the stepper buttons, as a learner would. */
    async gotoStep(n) {
      for (let guard = 0; guard < 40; guard++) {
        const cur = await currentStep();
        if (cur === n) break;
        await page.locator('.stepper-nav button')[cur < n ? 'last' : 'first']().click();
        await page.waitForTimeout(150);
      }
      await page.waitForTimeout(300);
    },
    /** 「⟲ 重置模擬」 */
    async resetSim() { await page.locator('.sim-reset').click(); await page.waitForTimeout(300); },
    /** Wiring bench: click one terminal (`'G1.L+'`). */
    async clickTerminal(ref) {
      const dot = page.locator(`[data-ref="${ref}"] circle`).first();
      await ((await dot.count()) ? dot : page.locator(`[data-ref="${ref}"]`)).click();
    },
    /** Wiring bench: connect two terminals by clicking them in turn. */
    async connect(a, b) { await t.clickTerminal(a); await t.clickTerminal(b); await page.waitForTimeout(80); },
    /** Wiring bench: click the i-th learner wire (selects it; in clamp-meter mode: measures it). */
    async clickWire(index = 0, selector = '.fa-bench-wire.user') {
      const p = await screenPoint(selector, index, 0.5);
      if (!p) throw new Error(`no wire ${index} for ${selector}`);
      await page.mouse.click(p.x, p.y);
    },
    /** Wiring bench: select the i-th learner wire and press 「✕ 移除」. */
    async removeWire(index = 0) { await t.clickWire(index); await page.locator('.fa-bench-remove').click(); await page.waitForTimeout(80); },
    /** Press and hold an element for `ms`, then release (pushbuttons). */
    async hold(selector, ms = 400) {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) throw new Error(`hold: ${selector} not found`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(ms);
      await page.mouse.up();
    },
    async press(selector) {
      const box = await page.locator(selector).first().boundingBox();
      if (!box) throw new Error(`press: ${selector} not found`);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
    },
    async release() { await page.mouse.up(); },
    /** Screenshot of the simulation pane only (or the whole page with `full: true`). */
    async shot(file, { full = false } = {}) {
      if (full) await page.screenshot({ path: file, fullPage: true });
      else await page.locator('.sim-card').screenshot({ path: file });
    },
    wait: (ms) => page.waitForTimeout(ms),
    /** Close everything; returns the collected console errors and `[falab]` warnings. */
    async close() {
      await browser.close();
      await server.close();
      if (errors.length) console.log(`console problems (${errors.length}):\n  ${errors.join('\n  ')}`);
      return errors;
    },
  };
  return t;
}
