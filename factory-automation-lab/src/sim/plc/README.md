# `@/sim/plc` — a small PLC

A DOM-free model of a programmable logic controller for the lessons on control: a tag table,
the IEC 61131-3 standard function blocks, ladder logic, a Structured Text subset and the scan
cycle with a process image. Two widgets in `src/ui` show it: `LadderView` (ladder diagram with
live power flow and editing) and `TimingDiagram` (signals over time). Live examples:
`#/dev/ladder` (runtime, the three `LadderView` modes, a slot exercise checked with
`runScenario`, an ST editor with live compilation, the tag table) and `#/dev/timing-diagram`
(scan cycle and process image, timer blocks, an annotated UART character); their sources are
`src/dev/demos/ladder.ts` and `src/dev/demos/timing-diagram.ts`.

```ts
import { PlcRuntime, ld, compileST, runScenario } from '@/sim/plc';
import { LadderView } from '@/ui/ladder';
import { TimingDiagram } from '@/ui/timing';

const plc = new PlcRuntime({
  scanMs: 10,
  tags: [
    { name: 'Start',  type: 'BOOL', kind: 'input',  address: '%I0.0', comment: '啟動按鈕 (NO)' },
    { name: 'StopPB', type: 'BOOL', kind: 'input',  address: '%I0.1', comment: '停止按鈕 (NC)', initial: true },
    { name: 'Motor',  type: 'BOOL', kind: 'output', address: '%Q0.0' },
  ],
});
plc.load('main', ld('(Start | Motor) & StopPB => Motor'));   // seal-in; the stop button is wired NC

const view = new LadderView(host, { program: plc.program('main') as LadderProgram, tags: plc.tags });
// every animation frame:
plc.setInput('Start', startButtonIsDown);      // the outside world → physical inputs
plc.advance(dtSeconds * 1000);                 // runs the whole scans that fit
motor.on = plc.getOutput('Motor') === true;    // physical outputs → the outside world
view.setTrace(plc.lastTrace);
```

Everything is exported from `@/sim/plc` (`index.ts`). Time is always passed in, in
milliseconds; nothing here uses timers, the clock or `Math.random`.

| File | Contents |
| --- | --- |
| `tags.ts` | `TagTable`, `TagDef`, data types and value coercion |
| `time.ts` | `parseTimeLiteral`, `formatDuration`, `formatTimeLiteral`, `formatElapsed` |
| `fb.ts` | `TON`, `TOF`, `TP`, `CTU`, `CTD`, `CTUD`, `R_TRIG`, `F_TRIG`, `SR`, `RS` |
| `ladder.ts` | ladder model, `evalLadder` with power-flow trace, `validateLadder` |
| `ladderText.ts` | text notation: `ld`, `parseLadder`, `formatLadder` |
| `ladderEdit.ts` | immutable editing helpers |
| `st.ts` | Structured Text: `compileST`, `StProgram` |
| `runtime.ts` | `PlcRuntime` (scan cycle, process image, modes, force, faults), `runScenario` |

## Tags

```ts
interface TagDef {
  name: string;                      // letters, digits, _ ; case-insensitive; dots allowed ("T1.Q")
  type: 'BOOL' | 'INT' | 'DINT' | 'REAL' | 'TIME';
  initial?: boolean | number;
  address?: string;                  // "%I0.0", "%QW2": for display; "%…" also works as a name in get/set
  comment?: string;
  kind?: 'input' | 'output' | 'memory';   // default 'memory'
  retain?: boolean;                  // keeps its value over a warm restart
}
const tags = new TagTable(defs);
tags.get('motor'); tags.set('Count', 5); tags.bool('Motor'); tags.num('Count'); tags.toggle('Motor');
tags.has(name); tags.def(name); tags.defs(); tags.define(def);
tags.reset(); tags.resetNonRetain(); const snap = tags.snapshot(); tags.restore(snap);
```

* `INT` wraps at 16 bits (`32767 + 1 → -32768`), `DINT` at 32 bits, `REAL` is single precision,
  `TIME` is a number of milliseconds. A non-integer written to an integer tag is rounded to the
  nearest even (IEC rule).
* `get`/`set` of an unknown name throw `UnknownTagError`: that is a mistake of the lesson author,
  not of the learner. Learner-facing code paths (ladder evaluation, ST) never throw; they report
  diagnostics or faults as data.
* `kind` matters only to `PlcRuntime`: `input` tags are overwritten from the physical inputs at
  the start of every scan, `output` tags are copied to the physical outputs at its end.

## Function blocks (`fb.ts`)

Plain classes with `update(inputs, dtMs)` and public output fields, exactly as in IEC 61131-3:

```ts
const t = new TON();
t.update({ IN: true, PT: 3000 }, 10);   // call once per scan; dtMs = time since the previous call
t.Q; t.ET;
```

| Block | Inputs | Outputs | Behaviour |
| --- | --- | --- | --- |
| `TON` | `IN`, `PT` | `Q`, `ET` | `Q` goes TRUE once `IN` has been TRUE for `PT`; drops with `IN` |
| `TOF` | `IN`, `PT` | `Q`, `ET` | `Q` follows `IN` up at once, drops `PT` after `IN` went FALSE |
| `TP` | `IN`, `PT` | `Q`, `ET` | rising edge of `IN` gives a pulse of exactly `PT`; not retriggerable |
| `CTU` | `CU`, `R`, `PV` | `Q`, `CV` | counts rising edges of `CU`; `Q = CV >= PV`; `R` clears |
| `CTD` | `CD`, `LD`, `PV` | `Q`, `CV` | counts down; `Q = CV <= 0`; `LD` loads `PV` |
| `CTUD` | `CU`, `CD`, `R`, `LD`, `PV` | `QU`, `QD`, `CV` | both; `R` wins over `LD` |
| `R_TRIG` / `F_TRIG` | `CLK` | `Q` | TRUE for one call after a rising / falling edge |
| `SR` / `RS` | `S1`,`R` / `S`,`R1` | `Q1` | set-dominant / reset-dominant latch |

Counter values stay within the `INT` range. `F_TRIG` fires on its very first call when `CLK` is
FALSE (a quirk of the standard's definition; `R_TRIG` fires on the first call when `CLK` is
TRUE). `FB_INFO[type]` lists the inputs and outputs with their types, `createFb(type)` makes one.

## Ladder logic

### Text notation (`ld`, `parseLadder`, `formatLadder`)

One rung per line (or separated by `;`): `conditions => outputs`.

| Write | Means |
| --- | --- |
| `X` | normally-open contact: conducts while tag `X` is TRUE |
| `!X` | normally-closed contact: conducts while `X` is FALSE |
| `P(X)` / `N(X)` | rising / falling edge contact: conducts for one scan (`^X`, `↑X`, `↓X` also accepted) |
| `A & B`, `A AND B` | series (AND) |
| `A \| B`, `A OR B` | parallel branches (OR); `&` binds tighter; group with `( )` |
| `X > 5`, `A = B`, `<>`, `>=`, `<`, `<=` | comparison of tags or numbers (`==` and `!=` are accepted) |
| `TRUE` | a plain wire (rung without condition) |
| `?` | empty slot for the learner; `?X`, `?!X`, `?P(X)` a pre-filled slot |
| `=> Y` | coil; `=> !Y` negated coil; `=> S Y` set (latch); `=> R Y` reset (unlatch) |
| `=> TON T1 3s` | timer `TON` / `TOF` / `TP`; preset `3s`, `500ms`, `1m30s`, `T#3s` or a number of ms |
| `=> CTU C1 5` | counter `CTU` / `CTD` with preset value |
| `=> R T1`, `=> RES C1` | reset a timer or counter instance (`CTD`: load `PV`) |
| `=> MOV 100 Speed` | copy a value; `ADD a b dst`, `SUB`, `MUL`, `DIV` |
| `=> Y1, S Y2, TON T1 1s` | several outputs on one rung |
| `// text` | comment of the next rung (a trailing `// text` on the rung line also works) |

```ts
const program = ld(`
  // 啟動／停止自保持
  (Start | Motor) & StopPB => Motor
  Motor => TON T1 3s
  T1.Q => Lamp
  Sensor & Motor => CTU C1 5
  C1.Q => BatchDone
  Reset => R C1
`, { tags });                         // with tags: unknown names are errors (with a suggestion)

const r = parseLadder(text, { tags });   // for text typed by a learner: never throws
if (!r.ok) r.errors;                     // [{ line, col, pos, length, code, message /* zh-TW */ }]
formatLadder(program);                   // canonical text; ld(formatLadder(p)) gives p again
```

`ld` throws on a syntax error (author mistakes should fail loudly), `parseLadder` returns them.
A timer or counter publishes its outputs as tags named after the instance, defined
automatically: `T1.Q` (BOOL), `T1.ET` (TIME), `C1.Q`, `C1.CV` (INT). Use them as contacts or in
comparisons (`T1.Q`, `C1.CV >= 3`).

### Model and evaluation

```ts
interface LadderProgram { rungs: Rung[] }
interface Rung { comment?: string; in: LdInput; out: LdOutput[] }
type LdInput =
  | { t: 'contact'; tag: string; mode: 'NO' | 'NC' | 'P' | 'N'; slot?: boolean }
  | { t: 'compare'; op: 'EQ' | 'NE' | 'GT' | 'GE' | 'LT' | 'LE'; a: string | number; b: string | number }
  | { t: 'series'; items: LdInput[] } | { t: 'parallel'; branches: LdInput[] } | { t: 'wire' };
type LdOutput =
  | { t: 'coil'; tag: string; mode: 'normal' | 'negated' | 'set' | 'reset'; slot?: boolean }
  | { t: 'timer'; fb: 'TON' | 'TOF' | 'TP'; inst: string; ptMs: number }
  | { t: 'counter'; fb: 'CTU' | 'CTD'; inst: string; pv: number }
  | { t: 'reset'; inst: string }
  | { t: 'move'; src: string | number; dst: string }
  | { t: 'math'; op: 'ADD' | 'SUB' | 'MUL' | 'DIV'; a: string | number; b: string | number; dst: string };

const state = createLadderState();                       // timers, counters, edge memories
const trace = evalLadder(program, tags, state, dtMs);    // one scan; PlcRuntime does this for you
```

Rules (the ones a learner has to know, so the model keeps them exactly):

* Rungs run top to bottom, once per scan. A coil writes its tag immediately, so a later rung in
  the same scan already sees the new value, and when two rungs drive the same coil **the last
  one wins**.
* An ordinary coil writes TRUE or FALSE every scan; `S` / `R` coils and `MOV` / math act only
  while the rung is TRUE. Timers and counters are called every scan with the rung state as their
  `IN` / `CU` / `CD`.
* A contact with an empty tag (an unfilled slot) or an unknown tag never conducts.
* Edge contacts conduct for exactly one scan. Each has its own memory, which starts at FALSE: a
  tag that is already TRUE in the first scan gives one `P` pulse.
* Division by zero in `DIV` leaves the destination unchanged and reports a diagnostic.

Every element has an id: `r2.in` (the whole condition of rung 2, 0-based), `r2.in.0.1` (second
child of the first child …), `r2.out.0` (first output). `inputId`, `outputId`, `parseElementId`,
`getElement`, `findElementId` and `walkLadder` work with them.

```ts
interface LadderTrace {
  inputs: Record<string, { in: boolean; out: boolean }>;  // power at the left / right of every input element
  outputs: Record<string, boolean>;                       // power reaching every output element
  rungs: boolean[];                                       // result of each rung's condition
  diagnostics: LadderDiagnostic[];                        // problems met while evaluating
}
validateLadder(program, tags);   // static check → LadderDiagnostic[] ({ id, code, severity, subject?, detail })
describeLadderDiagnostic(d);     // zh-TW sentence for the learner
ladderUsage(program);            // { reads, writes, instances } — e.g. "does the program use Motor as a contact?"
```

Diagnostic codes: `unknown-tag`, `empty-slot`, `type-mismatch`, `duplicate-coil` (warning: the
double-coil mistake), `write-to-input` (warning), `unknown-instance`, `instance-conflict`,
`duplicate-instance`, `bad-parameter`, `div-by-zero`.

### Editing helpers (`ladderEdit.ts`)

All return a new program and leave the argument untouched (an invalid id returns the same
object): `replaceElement(p, id, el)`, `deleteElement(p, id)`, `insertSeries(p, id, el, 'after' | 'before')`,
`insertParallel(p, id, el)`, `addOutput(p, rung, out, index?)`, `addRung(p, rung?, index?)`,
`removeRung(p, i)`, `moveRung(p, from, to)`, `setRungComment(p, i, text)`, `emptyContact()`,
`emptyRung()`, `normalizeLadder(p)`. `LadderView` uses them; a lesson rarely needs them directly.

## Structured Text (`st.ts`)

```ts
const r = compileST(source, { tags });       // options: { tags?, maxLoopIterations? = 10000 }
if (!r.ok) editor.setErrors(r.errors);       // [{ line, col, code, message /* zh-TW */ }]
else {
  r.warnings;                                // e.g. write-to-input
  plc.load('main', r.program);               // or: r.program.run({ tags, dtMs }) → { lines, fault }
}
```

`run` returns the source lines it executed (`lines`, for highlighting) and a `fault` (or null):
`{ code: 'div-by-zero' | 'loop-limit' | 'unknown-tag', line, detail }`; `describeStFault(fault)`
gives the zh-TW text. `program.variables()` and `program.getVar('tMix.ET')` read the local
variables and function-block instances for a watch table; `program.reset()` re-initialises them.

### The subset

```
program    = [ "PROGRAM" name ] { "VAR" { name {"," name} ":" type [ ":=" constant ] ";" } "END_VAR" }
             { statement } [ "END_PROGRAM" ]
type       = BOOL | INT | DINT | REAL | TIME | TON | TOF | TP | CTU | CTD | CTUD | R_TRIG | F_TRIG | SR | RS
statement  = variable ":=" expression ";"
           | instance "(" [ param { "," param } ] ")" ";"         param = name ":=" expression | name "=>" variable
           | "IF" e "THEN" … { "ELSIF" e "THEN" … } [ "ELSE" … ] "END_IF"
           | "CASE" e "OF" { label {"," label} ":" … } [ "ELSE" … ] "END_CASE"     label = int | int ".." int
           | "FOR" v ":=" e "TO" e [ "BY" e ] "DO" … "END_FOR"
           | "WHILE" e "DO" … "END_WHILE" | "REPEAT" … "UNTIL" e "END_REPEAT"
           | "EXIT" ";" | "RETURN" ";" | ";"
```

* Operators, loosest first: `OR`; `XOR`; `AND` / `&`; `=` `<>`; `<` `>` `<=` `>=`; `+` `-`;
  `*` `/` `MOD`; `NOT` and unary `-`. Parentheses as usual. Note that `NOT x > 5` means
  `(NOT x) > 5` and is rejected; write `NOT (x > 5)`.
* Literals: `123`, `1_000`, `16#FF`, `2#1010`, `1.5`, `2.0e-3`, `TRUE`, `FALSE`, `T#5s`,
  `T#500ms`, `T#1m30s`, `TIME#2h`.
* Names are case-insensitive: tags of the controller, `VAR` locals, members of a block instance
  (`tMix.Q`, `tMix.ET`), dotted tags made by a ladder unit (`T1.Q`), direct addresses (`%I0.0`).
  An unknown name is a compile error with a "did you mean" hint.
* Functions: `ABS`, `MIN`, `MAX`, `LIMIT(min, x, max)`, `SEL(g, in0, in1)`, `TRUNC`, and the
  conversions `INT_TO_REAL`, `REAL_TO_INT`, `DINT_TO_INT`, `BOOL_TO_INT`, `TIME_TO_DINT`, … (any
  pair of the five types) or `TO_INT(x)`, `TO_REAL(x)`, ….
* Comments: `(* … *)`, `/* … */`, `// …`. The `;` after `END_IF` etc. is optional.
* Typing is strict, as on a real controller: `BOOL`, numbers and `TIME` do not mix; `INT → DINT
  → REAL` widen implicitly, the other direction needs a conversion (`REAL_TO_INT` rounds to
  nearest even, `TRUNC` cuts). `INT` arithmetic wraps at 16 bits **before** the assignment:
  `Total := Count * 1000` overflows for `Count = 100`; write `INT_TO_DINT(Count) * 1000`.
  Integer `/` truncates (`7 / 2 = 3`, also in `r := 7 / 2` for a REAL `r`).
* Block calls use named parameters; inputs that are left out keep their last value; outputs are
  read as `inst.Q` or bound with `Q => Lamp`. A timer measures the time since **its own previous
  call**, like a block that reads the system clock: a call inside an `IF` that is skipped for a
  while does not stop the clock, and the block never sees `IN` go FALSE (the classic mistake).
* `AND` / `OR` evaluate both sides (no short-circuit), so `x <> 0 AND 10 / x > 1` faults for
  `x = 0`; guard with `IF`.

Compile errors are written for learners and point at the place to fix: a missing `;` is
reported at the end of the statement's own line, an unclosed `IF` at its `IF`. Habits from other
languages get their own messages (`=` for assignment, `==`, `!=`, `&&`, `||`, `!`, braces,
`ELSE IF` without a second `END_IF`, `5s` instead of `T#5s`). Only the first syntax error is
reported; when the syntax is fine, all name and type errors are listed, sorted by line.
Error codes: `syntax`, `expected-semicolon`, `expected-keyword`, `unclosed-block`, `bad-literal`,
`unsupported`, `unknown-identifier`, `unknown-type`, `unknown-member`, `unknown-parameter`,
`unknown-function`, `duplicate-name`, `type-mismatch`, `not-assignable`, `bad-argument`,
`duplicate-case`, `misplaced-exit`; warning: `write-to-input`.

Not supported (reported as `unsupported` or as a syntax error): strings, arrays, structures,
pointers, user functions and function blocks, `VAR_INPUT` and friends, `**`, typed literals
(`INT#5`), bit-string types (`WORD`, `BYTE`) and bitwise logic on integers.

## The controller: `PlcRuntime`

One scan is three phases; the split between physical I/O and the process image is the point of
the model:

```
          setInput()                                                getOutput()
 sensors ───────────► physical inputs                physical outputs ───────────► actuators
                            │ 1 readInputs()                ▲ 3 writeOutputs()
                            ▼                               │
                      input tags ──► 2 execute(): units in load order ──► output tags
                      (image)           (ladder, ST, callbacks; tags only)   (image)
```

* The program never sees an input change before the next input read, and the outside world never
  sees a result before the next output write. An input pulse that begins and ends between two
  input reads is lost.
* Execution takes no simulated time: a scan lasts exactly `scanMs`, and timers advance by
  `scanMs` per scan.

```ts
const plc = new PlcRuntime({ tags, scanMs: 10, watchdogMs: 150, mode: 'RUN', maxScansPerAdvance: 1000 });

plc.load('main', ladderProgram | stProgram | (ctx) => { … });   // same name again: replace in place
plc.unload(name); plc.unitList(); plc.program(name);

plc.setInput(tag, value); plc.getInput(tag); plc.getOutput(tag); plc.inputs(); plc.outputs();

plc.advance(dtMs);     // whole scans that fit; the remainder is carried over; returns the number of scans
plc.scan();            // exactly one scan (finishes a scan begun with stepPhase); false if in STOP
plc.readInputs(); plc.execute(); plc.writeOutputs();   // the phases one by one
plc.stepPhase();       // runs the phase that is due and returns its name; plc.phase tells which is next

plc.mode;              // 'RUN' | 'STOP' (assignable; also setMode)
plc.restart('warm' | 'cold'); plc.reset();
plc.force(tag, value | undefined); plc.forcedValue(tag); plc.forces();
plc.scanCount; plc.timeMs; plc.scanMs; plc.fault;
plc.lastTrace; plc.trace(unit?);          // LadderTrace of the latest scan
plc.executedLines(unit?);                 // source lines an ST unit ran in the latest scan
```

* **Units** run in the order they were first loaded. Replacing a ladder unit keeps its timers,
  counters and edge memories (an online change). A callback unit gets
  `{ tags, dtMs, timeMs, scanCount, firstScan }` and may return `{ fault }`.
* **STOP** executes nothing and switches every physical output off. **STOP → RUN** is a warm
  restart: tags without `retain` return to their initial values, timers, counters, edge memories
  and ST locals are cleared, a fault is acknowledged. `restart('warm')` does the same from any
  state and ends in RUN; `restart('cold')` (the default of `restart()`) also clears retentive
  tags, the scan counter and PLC time. Neither touches the physical inputs or the forces.
  `reset()` is "back to the state after construction": cold restart, inputs back to the tags'
  initial values, forces removed, the mode given to the constructor.
* **Force**: a forced input replaces the physical input in the image; a forced output drives the
  terminal while the program keeps computing its own value in the tag; a forced memory tag is
  rewritten before and after every execution. Forces do not drive outputs in STOP.
* **Faults**: when a unit reports a fault or the scan time exceeds `watchdogMs`, the controller
  goes to STOP with the outputs off and `plc.fault = { code: 'watchdog' | 'program-fault', unit,
  cause, line?, detail, scan }` (`cause`: `cycle-time`, `loop-limit`, `div-by-zero`, …).
  `describePlcFault(fault)` gives the zh-TW text. An ST loop that does not end is a `watchdog`
  fault. Ladder evaluation never faults; its problems are in `trace.diagnostics`.
* If the tag table defines a BOOL tag `FirstScan`, it is TRUE during the first scan after a
  restart.

### Checking a program by what it does: `runScenario`

```ts
const result = runScenario(plc, [
  { label: '一開始馬達不轉', expect: { Motor: false } },
  { label: '按下啟動',       set: { Start: true },   expect: { Motor: true } },
  { label: '放開後自保持',   set: { Start: false },  scans: 3, expect: { Motor: true } },
  { label: '按下停止',       set: { StopPB: false }, expect: { Motor: false } },
  { label: '等 3 秒',        ms: 3000, expect: { Lamp: false } },
]);
result.ok; result.mismatches;   // [{ step, label, tag, expected, actual }]
result.fault;
```

Each step applies `set` (input tags at the physical input, other tags directly), runs `scans`
scans (default 1) or `ms` of PLC time, then checks `expect` (output tags at the physical output,
other tags in the table).

## Widgets

### `LadderView` (`@/ui/ladder`)

```ts
const view = new LadderView(parent, {
  program,                     // LadderProgram
  tags,                        // TagTable: live tag state, ET / CV read-outs, comments, addresses
  trace,                       // LadderTrace | null
  onToggleTag(tag) { … },      // a contact was clicked (read-only elements) or 「切換」 was pressed
  editable: false,             // false | 'slots' | 'full'
  tagChoices,                  // string[] or { contacts?: string[]; coils?: string[] }
  onEdit(program) { … },       // the learner changed the program (the view already shows it)
  showComments: true, showAddresses: false, label: '階梯圖',
});
view.setTrace(plc.lastTrace);  // every frame; cheap: only classes and texts change
view.refresh();                // repaint from the tag table without a new trace
view.setProgram(p); view.setEditable(mode); view.setOptions({ showAddresses: true });
view.highlightRung(i | null); view.program; view.destroy();
```

* Thick green = power flows in this scan. Blue fill inside a contact or coil = its tag is TRUE.
  The two are independent: an NC contact whose tag is TRUE is filled but does not conduct.
* `'slots'`: only elements with `slot: true` (text notation `?`) can be changed, through a
  popover offering `tagChoices` and the contact or coil type. Slots stay slots, so the learner
  can change the answer. `'full'`: every element opens the popover (tag, type, 「＋ 串聯」,
  「＋ 並聯」, 「刪除」, output kind coil / TON / TOF / TP / CTU / CTD with PT / PV), rungs can be
  added and deleted.
* After every edit `onEdit` gets the new program: load it into the runtime
  (`plc.load('main', p)`) and run your check. The view clears its trace until the next
  `setTrace`.
* Without `tagChoices` the popover offers every BOOL tag of `tags` (coils: without inputs);
  `<inst>.Q` of the program's timers and counters is always offered for contacts.
* Elements are focusable (`Tab`, `Enter` / `Space`, `Esc` closes the popover) and at least
  64 × 50 px (56 × 50 in the compact layout). In a narrow container the view first switches to
  that compact layout (tag comments are cut to the cell width instead of widening it); a diagram
  that is still wider scrolls horizontally, with a shade at the edge that has more. A rung of
  three short-named contacts in series and a coil fits a 360 px phone; split longer conditions
  over several rungs with a memory bit.

### `TimingDiagram` (`@/ui/timing`)

```ts
const td = new TimingDiagram(parent, {
  lanes: [
    { id: 'in',  label: '實體輸入', kind: 'digital' },
    { id: 'et',  label: 'ET', kind: 'analog', range: [0, 1000], unit: 'ms', step: false, height: 54 },
    { id: 'bus', label: '資料', kind: 'bus', color: '--series-2', format: (v) => `0x${Number(v).toString(16)}` },
  ],
  window: 6,                   // streaming: seconds kept visible …
  // range: [t0, t1],          // … or a fixed range; with neither the view fits the data
  timeUnit: 's',               // 's' | 'ms' | 'µs' — labels only, data is always in seconds
  labelWidth, title,
});
td.push(t, { in: true, et: 120 });                   // append samples at time t (s)
td.setData('bus', [[0, null], [0.001, 0x41], [0.009, null]]);   // whole trace of a lane
td.setMarkers([{ t: 0, label: '起始', color: '--warn' }]);
td.setSpans([{ lane: 'in', t0: 0, t1: 0.0001, label: 'Start' }, { t0: 1, t1: 2, label: '逾時' }]);
td.setRange(t0, t1); td.setWindow(seconds); td.valueAt('in', t); td.clear(); td.destroy();
```

* A value holds until the next sample of that lane. Digital: boolean or 0 / 1; `null` draws
  "unknown". Bus: number or text per segment, `null` = idle. Analog: straight lines between
  samples, or `step: true` for a held value.
* `push` with a time earlier than the previous one starts over (handy when the simulation is
  reset). Lanes missing from a `push` keep their value.
* A span with `lane` shades that lane and puts its label inside it (bit cells); without `lane` it
  covers all lanes and the label goes above them, next to the marker labels. Labels that do not
  fit are left out.
* Pointer or arrow keys move a cursor that reads the time and every lane's value.

## Notes for lesson authors

**Bind the physical I/O to your simulation, in this order, every frame:**

```ts
const loop = createLoop((dt) => {
  process.step(dt);                                          // 1. the plant moves
  plc.setInput('Sensor', process.boxAtSensor());             // 2. sensors → physical inputs
  plc.setInput('LevelRaw', Math.round((tank.level / 100) * 27648));   //    analog value as raw counts (INT)
  plc.advance(dt * 1000);                                    // 3. the controller scans
  process.motorOn = plc.getOutput('Motor') === true;         // 4. physical outputs → actuators
  view.setTrace(plc.lastTrace);                              // 5. show it
});
```

Read actuators with `getOutput`, not from the tag table: only the physical output goes off in
STOP or on a fault, and only it honours forces. Use `tags.get` for what the *program* sees.

* **Wire stop buttons NC.** Give the tag `initial: true`, set the input to FALSE while the
  button is pressed, and use a normally-open contact in the program
  (`(Start | Motor) & StopPB => Motor`). A broken wire then stops the machine; the lesson can
  show it by setting the input FALSE. `#/dev/ladder` has this exercise.
* **Momentary buttons**: set the input on pointer-down and clear it on pointer-up. With a 10 ms
  scan every click is seen; if the lesson slows the scan down, short clicks are lost — which is
  the lesson of `#/dev/timing-diagram`.
* **Show the scan cycle** with `stepPhase()` (one phase per click) or by calling `readInputs()`
  and later `execute(); writeOutputs()` yourself, as the timing demo does.
* **Analog scaling**: keep raw counts in `INT` tags (0…27648 is a common full scale) and let the
  learner scale in ST: `Temp := INT_TO_REAL(Raw) * 100.0 / 27648.0;`.

**Detect task completion by behaviour, not by the shape of the program.** There are many correct
ladder diagrams for one job. Run the learner's program in a fresh controller against a scenario:

```ts
function sealInWorks(program: LadderProgram): boolean {
  const test = new PlcRuntime({ tags: TAGS });        // not the controller on screen
  test.load('main', program);
  return runScenario(test, SEAL_IN_STEPS).ok;
}
new LadderView(host, { program, tags: plc.tags, editable: 'slots', tagChoices: ['Start', 'StopPB', 'Motor'],
  onEdit: (p) => { plc.load('main', p); if (sealInWorks(p)) ctx.completeTask('seal-in'); } });
```

* For ST: `const r = compileST(text, { tags }); if (r.ok) { test.load('main', r.program); … }`.
  Compile once per controller: a compiled program holds its local variables and timers.
* Include the negative cases in the scenario ("released stop: the motor must not restart"); a
  scenario of only positive steps accepts `TRUE => Motor`.
* The first mismatch (`result.mismatches[0].label`) is a ready-made hint for the learner.
* To require a construct ("use a timer"), ask the model: `ladderUsage(p).instances.some((i) =>
  i.fb === 'TON')`, `validateLadder(p, tags)` for `duplicate-coil` or `empty-slot`.
* For "the learner operated the plant correctly" tasks, watch the live controller in the loop
  (`plc.getOutput('Lamp') === true && plc.timeMs > …`).
* `solveTask(id)` can load a known-good program (`view.setProgram(ld(SOLUTION)); plc.load(…)`)
  and call `ctx.completeTask(id)`.

## Limits of the model

* One cyclic task; no interrupts, no task priorities, no jitter. Execution takes no time: a scan
  lasts exactly `scanMs`, however much code runs. The watchdog therefore only trips for a
  configured `scanMs > watchdogMs` and for ST loops that hit the iteration limit.
* I/O modules are ideal: no input filter time, no relay or transistor switching delay, no
  diagnostics. Analog values are plain numbers in tags.
* Data types: `BOOL`, `INT`, `DINT`, `REAL`, `TIME` only. No bytes or words, no bit access
  (`%MW10.3`), no strings, arrays or structures. Addresses are labels: `%I0.0` and `%IW0` do not
  overlap in memory.
* Ladder: contacts, comparisons, coils, `TON` / `TOF` / `TP`, `CTU` / `CTD`, `MOV` and four math
  boxes. Blocks sit on the output side only (no `Q` output continuing the rung: use the
  `<inst>.Q` contact in a later rung), no jumps, subroutines or `CTUD` box.
* ST is the subset above. Division by zero and `MOD` by zero stop the controller with a fault,
  for integers and REAL alike; real controllers differ here (some deliver 0 or infinity).
* A warm restart resets everything that is not `retain`; real controllers also distinguish
  retentive timers and battery-backed areas.
* Timers count in whole scans (resolution = `scanMs`), as on a real PLC without interrupts.
