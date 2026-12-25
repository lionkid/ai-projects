/**
 * Compact text notation for ladder programs: one rung per line, `inputs => outputs`.
 *
 * ```
 * // 自保持：啟動後由 Motor 自己的接點保持
 * (Start | Motor) & !Stop & !Overload => Motor
 * Motor => TON T1 3s
 * T1.Q => Fan
 * P(Sensor) => CTU C1 5
 * C1.Q => S BatchDone
 * Ack => R BatchDone, R C1
 * Level > 80 => Alarm
 * ```
 *
 * Inputs    `X` NO contact · `!X` NC contact · `P(X)` or `^X` rising edge · `N(X)` falling edge ·
 *           `A & B` series · `A | B` parallel · `( … )` grouping (`&` binds tighter than `|`) ·
 *           `Level > 80` comparison (`=`, `<>`, `>`, `>=`, `<`, `<=`) · `TRUE` plain wire ·
 *           `?` empty exercise slot, `?X` / `?!X` a pre-filled slot.
 * Outputs   `X` coil · `!X` negated coil · `S X` set · `R X` reset · `TON T1 3s` (also TOF, TP) ·
 *           `CTU C1 5` (also CTD) · `R C1` / `RES C1` reset a timer or counter ·
 *           `MOV src dst` · `ADD a b dst` (also SUB, MUL, DIV) · several outputs separated by `,`.
 * Rungs are separated by a new line or `;`. A `// comment` line becomes the comment of the next rung.
 */
import { walkLadder } from './ladder';
import type {
  CoilMode, CompareOp, ContactMode, CounterFb, LadderProgram, LdCoil, LdContact, LdInput, LdOutput, MathOp, Operand, Rung, TimerFb,
} from './ladder';
import { normalizeInput } from './ladderEdit';
import type { TagTable } from './tags';
import { formatDuration, parseTimeLiteral } from './time';

export type LadderParseCode =
  | 'unexpected-char' | 'bad-number' | 'expected-input' | 'expected-arrow' | 'expected-output' | 'expected-tag'
  | 'unbalanced-paren' | 'bad-negation' | 'bad-parameter' | 'unexpected-token' | 'unknown-tag';

export interface LadderParseError {
  /** 1-based line and column of the offending text. */
  line: number;
  col: number;
  /** 0-based character offset and length in the source. */
  pos: number;
  length: number;
  code: LadderParseCode;
  /** Learner-facing message (zh-TW). */
  message: string;
}

export type LadderParseResult = { ok: true; program: LadderProgram } | { ok: false; errors: LadderParseError[] };

type TokKind = 'id' | 'num' | 'sym' | 'nl' | 'comment' | 'eof';
interface Tok { k: TokKind; text: string; value: number; time: boolean; pos: number; line: number; col: number }

class ParseFail extends Error {
  constructor(readonly error: LadderParseError) { super(error.message); }
}

const SYMBOLS = ['=>', '==', '<>', '!=', '>=', '<=', '(', ')', '&', '|', '!', '^', '?', ',', '=', '<', '>', '-', '↑', '↓'];
const COMPARE: Record<string, CompareOp> = { '=': 'EQ', '==': 'EQ', '<>': 'NE', '!=': 'NE', '>': 'GT', '>=': 'GE', '<': 'LT', '<=': 'LE' };
const COMPARE_TEXT: Record<CompareOp, string> = { EQ: '=', NE: '<>', GT: '>', GE: '>=', LT: '<', LE: '<=' };
const ID_RE = /%?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*/y;
const NUM_RE = /[0-9][0-9A-Za-z_.]*/y;
const TIME_RE = /#[0-9A-Za-z_.+-]*/y;

function fail(tok: { pos: number; line: number; col: number; text: string }, code: LadderParseCode, message: string): never {
  throw new ParseFail({ line: tok.line, col: tok.col, pos: tok.pos, length: Math.max(1, tok.text.length), code, message });
}

function tokenize(src: string, errors: LadderParseError[]): Tok[] {
  const toks: Tok[] = [];
  let pos = 0;
  let line = 1;
  let lineStart = 0;
  const push = (k: TokKind, text: string, at: number, value = 0, time = false): void => {
    toks.push({ k, text, value, time, pos: at, line, col: at - lineStart + 1 });
  };
  while (pos < src.length) {
    const ch = src[pos];
    if (ch === '\n') { push('nl', '\n', pos); pos++; line++; lineStart = pos; continue; }
    if (ch === ' ' || ch === '\t' || ch === '\r') { pos++; continue; }
    if (ch === ';') { push('nl', ';', pos); pos++; continue; }
    if (src.startsWith('//', pos)) {
      let end = src.indexOf('\n', pos);
      if (end < 0) end = src.length;
      push('comment', src.slice(pos + 2, end).trim(), pos);
      pos = end;
      continue;
    }
    ID_RE.lastIndex = pos;
    const id = ID_RE.exec(src);
    if (id) {
      const upper = id[0].toUpperCase();
      if ((upper === 'T' || upper === 'TIME') && src[pos + id[0].length] === '#') {
        TIME_RE.lastIndex = pos + id[0].length;
        const text = id[0] + (TIME_RE.exec(src)?.[0] ?? '#');
        const ms = parseTimeLiteral(text);
        if (ms === null) {
          errors.push({ line, col: pos - lineStart + 1, pos, length: text.length, code: 'bad-number', message: `「${text}」不是正確的時間寫法，例如 3s、500ms、1m30s。` });
          push('num', text, pos, 0, true);
        } else push('num', text, pos, ms, true);
        pos += text.length;
        continue;
      }
      push('id', id[0], pos);
      pos += id[0].length;
      continue;
    }
    NUM_RE.lastIndex = pos;
    const num = NUM_RE.exec(src);
    if (num) {
      const text = num[0];
      if (/^\d+(\.\d+)?$/.test(text)) push('num', text, pos, Number(text));
      else {
        const ms = parseTimeLiteral(text);
        if (ms === null) errors.push({ line, col: pos - lineStart + 1, pos, length: text.length, code: 'bad-number', message: `「${text}」不是正確的數值或時間寫法（時間例如 3s、500ms、1m30s）。` });
        push('num', text, pos, ms ?? 0, true);
      }
      pos += text.length;
      continue;
    }
    const sym = SYMBOLS.find((s) => src.startsWith(s, pos));
    if (sym) { push('sym', sym, pos); pos += sym.length; continue; }
    errors.push({ line, col: pos - lineStart + 1, pos, length: 1, code: 'unexpected-char', message: `階梯文字記法裡不能出現「${ch}」。` });
    pos++;
  }
  push('eof', '', pos);
  return toks;
}

interface TagUse { tag: string; tok: Tok }

class Parser {
  private i = 0;
  readonly uses: TagUse[] = [];
  /** `R X` outputs that become instance resets when X turns out to be a timer or counter. */
  readonly resetCoils: LdCoil[] = [];
  /** `RES X` outputs: X must be a timer or counter of the program. */
  readonly resets: TagUse[] = [];

  constructor(private toks: Tok[]) {}

  peek(offset = 0): Tok { return this.toks[Math.min(this.i + offset, this.toks.length - 1)]; }
  next(): Tok { const t = this.peek(); if (this.i < this.toks.length - 1) this.i++; return t; }
  isSym(text: string, offset = 0): boolean { const t = this.peek(offset); return t.k === 'sym' && t.text === text; }
  isWord(word: string, offset = 0): boolean { const t = this.peek(offset); return t.k === 'id' && t.text.toUpperCase() === word; }
  atEnd(): boolean { const t = this.peek(); return t.k === 'nl' || t.k === 'eof' || t.k === 'comment'; }

  skipLine(): void { while (this.peek().k !== 'nl' && this.peek().k !== 'eof') this.next(); }

  private tag(what: string): string {
    const t = this.peek();
    if (t.k !== 'id' || this.isReserved(t)) fail(t, 'expected-tag', `${what}後面要接標籤名稱。`);
    this.next();
    this.uses.push({ tag: t.text, tok: t });
    return t.text;
  }

  private isReserved(t: Tok): boolean {
    const u = t.text.toUpperCase();
    return u === 'AND' || u === 'OR' || u === 'NOT' || u === 'TRUE';
  }

  rung(): Rung {
    if (this.isSym('=>')) fail(this.peek(), 'expected-input', '「=>」左邊需要條件；想要無條件通電請寫 TRUE。');
    const input = this.or();
    if (!this.isSym('=>')) {
      const t = this.peek();
      if (t.k === 'sym' && t.text === ')') fail(t, 'unbalanced-paren', '多了一個右括號「)」。');
      if (this.atEnd()) fail(t, 'expected-arrow', '這一階還沒有輸出：請在條件後面寫「=> 輸出」。');
      fail(t, 'expected-arrow', `條件之間要用 & (串聯) 或 | (並聯) 連接，條件結束後用「=>」接輸出；這裡卻是「${t.text}」。`);
    }
    this.next();
    const out: LdOutput[] = [this.output()];
    while (this.isSym(',')) { this.next(); out.push(this.output()); }
    if (!this.atEnd()) {
      const t = this.peek();
      fail(t, 'unexpected-token', `輸出後面多了「${t.text}」；多個輸出請用逗號分開，下一階請換行。`);
    }
    return { in: normalizeInput(input), out };
  }

  private or(): LdInput {
    const branches = [this.and()];
    while (this.isSym('|') || this.isWord('OR')) { this.next(); branches.push(this.and()); }
    return branches.length === 1 ? branches[0] : { t: 'parallel', branches };
  }

  private and(): LdInput {
    const items = [this.unary()];
    while (this.isSym('&') || this.isWord('AND')) { this.next(); items.push(this.unary()); }
    return items.length === 1 ? items[0] : { t: 'series', items };
  }

  private contactBody(): LdContact | null {
    const t = this.peek();
    if (this.isSym('!') || this.isWord('NOT')) {
      this.next();
      if (this.isSym('(')) fail(this.peek(), 'bad-negation', '「!」只能放在單一標籤前面（常閉接點）。階梯圖沒有「整段反相」，請把條件拆成個別的常閉接點。');
      return { t: 'contact', tag: this.tag('「!」'), mode: 'NC' };
    }
    if (this.isSym('^') || this.isSym('↑')) { this.next(); return { t: 'contact', tag: this.tag('上升緣記號'), mode: 'P' }; }
    if (this.isSym('↓')) { this.next(); return { t: 'contact', tag: this.tag('下降緣記號'), mode: 'N' }; }
    if (t.k === 'id' && (t.text === 'P' || t.text === 'N' || t.text === 'p' || t.text === 'n') && this.isSym('(', 1)) {
      const mode: ContactMode = t.text.toUpperCase() === 'P' ? 'P' : 'N';
      this.next(); this.next();
      const tag = this.tag(`${mode}(`);
      if (!this.isSym(')')) fail(this.peek(), 'unbalanced-paren', `${mode}( ) 裡只能放一個標籤，而且要用「)」結束。`);
      this.next();
      return { t: 'contact', tag, mode };
    }
    if (t.k === 'id' && !this.isReserved(t)) return { t: 'contact', tag: this.tag(''), mode: 'NO' };
    return null;
  }

  private operand(): Operand {
    const t = this.peek();
    if (t.k === 'num') { this.next(); return t.value; }
    if (this.isSym('-') && this.peek(1).k === 'num') { this.next(); return -this.next().value; }
    if (t.k === 'id' && !this.isReserved(t)) return this.tag('');
    return fail(t, 'expected-input', `這裡需要標籤或數值，卻是「${t.text || '結尾'}」。`);
  }

  private unary(): LdInput {
    const t = this.peek();
    if (this.isSym('(')) {
      this.next();
      const inner = this.or();
      if (!this.isSym(')')) fail(this.peek(), 'unbalanced-paren', '少了右括號「)」。');
      this.next();
      return inner;
    }
    if (this.isSym('?')) {
      this.next();
      const body = this.contactBody();
      return body ? { ...body, slot: true } : { t: 'contact', tag: '', mode: 'NO', slot: true };
    }
    if (this.isWord('TRUE')) { this.next(); return { t: 'wire' }; }
    const isOperandStart = t.k === 'num' || (this.isSym('-') && this.peek(1).k === 'num');
    const compareAhead = t.k === 'id' && !this.isReserved(t) && this.peek(1).k === 'sym' && this.peek(1).text in COMPARE;
    if (isOperandStart || compareAhead) {
      const a = this.operand();
      const opTok = this.peek();
      if (opTok.k !== 'sym' || !(opTok.text in COMPARE)) fail(opTok, 'expected-input', '數值不能單獨當成接點：請寫成比較，例如 Level > 80。');
      this.next();
      const b = this.operand();
      return { t: 'compare', op: COMPARE[opTok.text], a, b };
    }
    const contact = this.contactBody();
    if (contact) return contact;
    if (this.atEnd() || this.isSym('=>')) fail(t, 'expected-input', '這裡少了一個接點或比較。');
    return fail(t, 'expected-input', `這裡需要接點、比較或左括號，卻是「${t.text}」。`);
  }

  private output(): LdOutput {
    const t = this.peek();
    if (this.isSym('?')) {
      this.next();
      if (this.isSym('!') || (this.peek().k === 'id' && !this.atEnd())) {
        const coil = this.coilBody();
        return { ...coil, slot: true };
      }
      return { t: 'coil', tag: '', mode: 'normal', slot: true };
    }
    if (this.isSym('!')) return this.coilBody();
    if (t.k !== 'id') {
      return fail(t, 'expected-output', '「=>」右邊需要輸出：線圈標籤、S/R、TON/TOF/TP、CTU/CTD、RES、MOV 或 ADD/SUB/MUL/DIV。');
    }
    const word = t.text.toUpperCase();
    const nextTok = this.peek(1);
    const operandNext = nextTok.k === 'id' || nextTok.k === 'num' || (nextTok.k === 'sym' && nextTok.text === '-');
    if ((word === 'TON' || word === 'TOF' || word === 'TP') && nextTok.k === 'id') {
      this.next();
      const inst = this.next().text;
      const pt = this.peek();
      if (pt.k !== 'num') fail(pt, 'bad-parameter', `${word} 需要設定時間 PT，例如 ${word} ${inst} 3s。`);
      this.next();
      return { t: 'timer', fb: word as TimerFb, inst, ptMs: pt.value };
    }
    if ((word === 'CTU' || word === 'CTD') && nextTok.k === 'id') {
      this.next();
      const inst = this.next().text;
      const neg = this.isSym('-');
      if (neg) this.next();
      const pv = this.peek();
      if (pv.k !== 'num' || pv.time || !Number.isInteger(pv.value)) fail(pv, 'bad-parameter', `${word} 需要整數的設定值 PV，例如 ${word} ${inst} 5。`);
      this.next();
      return { t: 'counter', fb: word as CounterFb, inst, pv: neg ? -pv.value : pv.value };
    }
    if (word === 'RES' && nextTok.k === 'id') {
      this.next();
      const inst = this.next();
      this.resets.push({ tag: inst.text, tok: inst });
      return { t: 'reset', inst: inst.text };
    }
    if (word === 'MOV' && operandNext) {
      this.next();
      const src = this.operand();
      return { t: 'move', src, dst: this.tag('MOV 的來源') };
    }
    if ((word === 'ADD' || word === 'SUB' || word === 'MUL' || word === 'DIV') && operandNext) {
      this.next();
      const a = this.operand();
      const b = this.operand();
      return { t: 'math', op: word as MathOp, a, b, dst: this.tag(`${word} 的兩個運算元`) };
    }
    return this.coilBody();
  }

  private coilBody(): LdCoil {
    if (this.isSym('!')) { this.next(); return { t: 'coil', tag: this.tag('「!」'), mode: 'negated' }; }
    const t = this.peek();
    const word = t.text.toUpperCase();
    if ((word === 'S' || word === 'R') && t.k === 'id' && this.peek(1).k === 'id') {
      this.next();
      const mode: CoilMode = word === 'S' ? 'set' : 'reset';
      const coil: LdCoil = { t: 'coil', tag: this.tag(word), mode };
      if (mode === 'reset') this.resetCoils.push(coil);
      return coil;
    }
    return { t: 'coil', tag: this.tag('「=>」'), mode: 'normal' };
  }
}

/** Closest known name within two edits, for "did you mean" hints. */
export function suggestName(name: string, candidates: readonly string[]): string | undefined {
  const a = name.toUpperCase();
  let best: string | undefined;
  let bestD = 3;
  for (const c of candidates) {
    const d = editDistance(a, c.toUpperCase(), bestD);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

function editDistance(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) >= cap) return cap;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Parse the text notation. With `tags`, every tag name must exist in the table (members of the
 * program's own timers and counters such as `T1.Q` are known automatically).
 * Errors are collected per rung, so one result can report several lines.
 */
export function parseLadder(text: string, opts: { tags?: TagTable } = {}): LadderParseResult {
  const errors: LadderParseError[] = [];
  const toks = tokenize(text, errors);
  const parser = new Parser(toks);
  const rungs: Rung[] = [];
  let comment: string[] = [];
  for (;;) {
    const t = parser.peek();
    if (t.k === 'eof') break;
    if (t.k === 'nl') { parser.next(); continue; }
    if (t.k === 'comment') { comment.push(t.text); parser.next(); continue; }
    try {
      const rung = parser.rung();
      const trailing = parser.peek();
      if (trailing.k === 'comment') { comment.push(trailing.text); parser.next(); }
      if (comment.length) rung.comment = comment.join('\n');
      rungs.push(rung);
    } catch (e) {
      if (!(e instanceof ParseFail)) throw e;
      errors.push(e.error);
      parser.skipLine();
    }
    comment = [];
  }
  const program: LadderProgram = { rungs };

  // `R X` resets the timer/counter X when the program declares one, otherwise it is a reset coil.
  const instances = new Map<string, TimerFb | CounterFb>();
  walkLadder(program, { output: (el) => { if (el.t === 'timer' || el.t === 'counter') instances.set(el.inst.toUpperCase(), el.fb); } });
  const instanceResets = new Set<LdCoil>(parser.resetCoils.filter((c) => instances.has(c.tag.toUpperCase())));
  if (instanceResets.size) {
    for (const rung of rungs) rung.out = rung.out.map((o) => (o.t === 'coil' && instanceResets.has(o) ? { t: 'reset', inst: o.tag } : o));
  }

  for (const use of parser.resets) {
    if (!instances.has(use.tag.toUpperCase())) errors.push(errorAt(use.tok, 'unknown-tag', `程式裡沒有名為「${use.tag}」的計時器或計數器可以重置。`));
  }

  if (opts.tags) {
    const names = opts.tags.defs().map((d) => d.name);
    for (const use of parser.uses) {
      if (opts.tags.has(use.tag)) continue;
      const [head, member] = use.tag.split('.');
      const fb = instances.get(head.toUpperCase());
      if (fb) {
        if (member === undefined) continue; // `R C1`
        const members = fb === 'CTU' || fb === 'CTD' ? ['Q', 'CV'] : ['Q', 'ET'];
        if (use.tag.split('.').length === 2 && members.includes(member.toUpperCase())) continue;
        errors.push(errorAt(use.tok, 'unknown-tag', `${fb} 「${head}」沒有「${member}」這個輸出，可以用的是 ${members.map((m) => `${head}.${m}`).join('、')}。`));
        continue;
      }
      const hint = suggestName(use.tag, names);
      errors.push(errorAt(use.tok, 'unknown-tag', `標籤表裡沒有「${use.tag}」${hint ? `，是不是想寫「${hint}」？` : '。'}`));
    }
  }
  errors.sort((a, b) => a.pos - b.pos);
  return errors.length ? { ok: false, errors } : { ok: true, program };
}

function errorAt(tok: Tok, code: LadderParseCode, message: string): LadderParseError {
  return { line: tok.line, col: tok.col, pos: tok.pos, length: Math.max(1, tok.text.length), code, message };
}

/**
 * Parse a program that is part of the lesson's own source and must be valid: returns the
 * program or throws an Error that lists every problem with its line and column.
 *
 * ```ts
 * const program = ld(`
 *   (Start | Motor) & !Stop => Motor
 *   Motor => TON T1 3s
 * `);
 * ```
 */
export function ld(text: string, opts: { tags?: TagTable } = {}): LadderProgram {
  const result = parseLadder(text, opts);
  if (result.ok) return result.program;
  throw new Error(`Invalid ladder text:\n${result.errors.map((e) => `  ${e.line}:${e.col} ${e.message}`).join('\n')}`);
}

function formatOperand(op: Operand): string {
  return typeof op === 'number' ? String(op) : op;
}

function contactText(el: LdContact): string {
  if (el.tag === '') return '?';
  const body = el.mode === 'NO' ? el.tag : el.mode === 'NC' ? `!${el.tag}` : `${el.mode}(${el.tag})`;
  return el.slot ? `?${body}` : body;
}

/** Text of an input tree, e.g. `(Start | Motor) & !Stop`. */
export function formatInput(el: LdInput, parent: 'series' | 'parallel' | null = null): string {
  switch (el.t) {
    case 'wire': return 'TRUE';
    case 'contact': return contactText(el);
    case 'compare': return `${formatOperand(el.a)} ${COMPARE_TEXT[el.op]} ${formatOperand(el.b)}`;
    case 'series': {
      if (el.items.length === 0) return 'TRUE';
      const text = el.items.map((i) => formatInput(i, 'series')).join(' & ');
      return parent !== null && el.items.length > 1 ? `(${text})` : text;
    }
    case 'parallel': {
      if (el.branches.length === 0) return '?';
      const text = el.branches.map((b) => formatInput(b, 'parallel')).join(' | ');
      return parent !== null && el.branches.length > 1 ? `(${text})` : text;
    }
  }
}

/** Text of one output element. `instances` are the timer/counter names of the whole program. */
export function formatOutput(el: LdOutput, instances?: ReadonlySet<string>): string {
  switch (el.t) {
    case 'coil': {
      if (el.tag === '') return '?';
      const body = el.mode === 'normal' ? el.tag : el.mode === 'negated' ? `!${el.tag}` : `${el.mode === 'set' ? 'S' : 'R'} ${el.tag}`;
      return el.slot ? `?${body}` : body;
    }
    case 'timer': return `${el.fb} ${el.inst} ${formatDuration(el.ptMs)}`;
    case 'counter': return `${el.fb} ${el.inst} ${el.pv}`;
    case 'reset': return `${instances?.has(el.inst.toUpperCase()) ? 'R' : 'RES'} ${el.inst}`;
    case 'move': return `MOV ${formatOperand(el.src)} ${el.dst}`;
    case 'math': return `${el.op} ${formatOperand(el.a)} ${formatOperand(el.b)} ${el.dst}`;
  }
}

/** Text of one rung without its comment, e.g. `Start & !Stop => Motor`. */
export function formatRung(rung: Rung, instances?: ReadonlySet<string>): string {
  return `${formatInput(rung.in)} => ${rung.out.map((o) => formatOutput(o, instances)).join(', ')}`;
}

/** Text of a whole program; `parseLadder(formatLadder(p))` gives back an equal program. */
export function formatLadder(program: LadderProgram): string {
  const instances = new Set<string>();
  walkLadder(program, { output: (el) => { if (el.t === 'timer' || el.t === 'counter') instances.add(el.inst.toUpperCase()); } });
  const lines: string[] = [];
  for (const rung of program.rungs) {
    if (rung.comment) for (const c of rung.comment.split('\n')) lines.push(`// ${c}`);
    lines.push(formatRung(rung, instances));
  }
  return lines.join('\n');
}
