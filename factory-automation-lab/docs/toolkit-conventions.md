# Toolkit conventions

Rules for anyone (human or agent) who adds to the shared code of Factory Automation Lab:
the simulation library in `src/sim/` and the widgets in `src/ui/`. Lesson authors read
`docs/lesson-authoring.md` instead.

## 1. Layout

```
src/sim/<module>/        DOM-free simulation code + vitest tests + README.md
  index.ts               the module's public API (re-exports)
  *.ts, *.test.ts
  README.md              what it models, API reference with short examples, limits of the model
src/sim/util/            shared helpers: createRng (seeded), EventQueue, hex formatting
src/ui/<widget>.ts       one widget per file; its CSS lives beside it as <widget>.css and is
                         imported by the widget (`import './wiring.css'`)
src/dev/demos/<name>.ts  gallery demo (default-exports a DevDemo) shown at #/dev/<name>
```

* `src/sim/**` never touches `document`, `window`, timers or `Math.random`. Time is passed in
  (`step(dtMs)` / `tick(nowMs)`); randomness comes from `createRng(seed)` in `@/sim/util`.
  Everything must run under vitest's `node` environment.
* Import the library by sub-path: `import { Circuit } from '@/sim/electrical'`. There is no
  global `@/sim` barrel.
* A widget module may import other stable `@/ui/*` files and `@/sim/*` types. While a widget is
  under construction it is NOT re-exported from `src/ui/index.ts` (a broken re-export breaks every
  lesson); demos import it by path, e.g. `import { WiringBench } from '@/ui/wiring'`.
* Do not edit shared files that you do not own (`src/styles.css`, `src/ui/index.ts`,
  `src/types.ts`, `src/app/*`, other modules). If you need a change there, report it.

## 2. Simulation library style

* Models are honest simplifications. State the simplification in the README ("wires are 10 mΩ
  resistors", "RSTP is modelled by its converged result plus a fixed recovery time"). Never
  invent behaviour a real device would not show; when a number is a typical value rather than
  a standard's requirement, say so in a comment.
* Numbers that come from standards must be right (Modbus function codes and limits, IEC 61131-2
  input thresholds, RS-485 unit loads, 4–20 mA / NAMUR NE 43 levels, default TCP ports…).
* SI units in code unless a field name says otherwise: seconds, volts, amps, ohms, hertz.
  Communication timing may use milliseconds with an `Ms` suffix (`timeoutMs`).
* Plain data + small classes. Public types exported and documented with TSDoc. No external
  dependencies.
* Diagnostics are data, not strings baked into logic: return codes/enums (`'timeout'`,
  `'crc-error'`) plus an English `detail` when helpful. zh-TW wording for learners belongs to
  the lesson or to a clearly separated `describe…()` helper that returns zh-TW text.
* Deterministic: same inputs → same outputs. Iterative solvers have an iteration cap and report
  non-convergence instead of looping.
* Tests: every public function has at least one test with hand-checked expected values. Protocol
  encoders are tested against known-good byte sequences. Aim for the tests to read as examples.

## 3. Widget style

* Theme: use the CSS custom properties from `src/styles.css` (`--fg`, `--fg-muted`, `--border`,
  `--bg-elev`, `--bg-sunken`, `--sim-bg`, `--accent`, `--ok`, `--warn`, `--danger`,
  `--series-1..8`, `--wire-hot`, `--wire-0v`, `--wire-mid`, `--wire-float`, `--wire-pe`,
  `--wire-data`, `--led-green|red|amber|blue|off`, `--dev-body`, `--dev-body-2`, `--dev-stroke`,
  `--terminal`). SVG picks them up through CSS classes, so a theme switch needs no code.
  Canvas widgets resolve them at draw time with `cssVar()` / `themeColor()` and re-render on the
  `fa-theme` window event (see `Canvas2D`).
* CSS class prefix `fa-`. One root class per widget (`fa-bench`, `fa-netdiag`, `fa-ladder`…).
* Interactive SVG/canvas roots carry the class `fa-surface` (the smoke test drags on it).
* API shape: stateful diagrams are classes (`new X(parent, opts)`) with `destroy()`; simple
  controls are functions returning a handle `{ el, set(...), ... }` like `src/ui/controls.ts`.
  Callbacks are passed in options (`onChange`, `onSelect`). No global event listeners survive
  `destroy()`.
* Pointer input must work with mouse and touch. Prefer click–click over drag for connecting
  things; make hit targets at least ~22 px. Keyboard: focusable elements get `tabindex="0"`,
  Enter/Space activates.
* Size: the simulation pane is roughly 600–820 px wide on desktop and 340–400 px on a phone.
  Use a `viewBox` so drawings scale; keep text at least ~11 px at 640 px width. When a drawing
  cannot shrink further, let its container scroll horizontally rather than overflow the page.
* Text shown to learners is Traditional Chinese (Taiwan) with English technical terms kept.
  Code comments and identifiers are English.
* Performance: no layout thrash in animation loops; update only what changed. Animations stop
  when the widget is destroyed and respect `prefers-reduced-motion` where it is cheap to do so.
* Every widget ships a gallery demo in `src/dev/demos/` that shows its main states and exercises
  its interaction, and passes `node scripts/smoke.mjs --dev <name>`.

## 4. Verifying your work

```bash
npx tsc --noEmit -p tsconfig.json            # whole project; fix errors in YOUR files
npx vitest run src/sim/<module>              # your tests
node scripts/smoke.mjs --dev <demo> --screens <scratch>/<your-folder>   # then LOOK at the PNGs
node scripts/smoke.mjs --dev <demo> --screens <scratch>/<your-folder> --dark --mobile
```

Other people may be editing other modules in the same checkout at the same time. If `tsc` reports
errors in files you do not own, ignore them (re-run after a short wait if they block you). Never
run git commands that change the repository (`add`, `commit`, `checkout`, `stash`, `reset`): the
coordinator commits. Put scratch files in your own sub-folder of the session scratchpad.
