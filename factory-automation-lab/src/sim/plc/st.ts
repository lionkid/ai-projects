/**
 * Structured Text (IEC 61131-3) for the lab PLC: a compiler for a teaching subset.
 *
 * ```ts
 * const r = compileST(source, { tags });
 * if (!r.ok) editor.setErrors(r.errors);          // { line, col, code, message (zh-TW) }
 * else plc.load('main', r.program);               // or: r.program.run({ tags, dtMs: 10 })
 * ```
 *
 * Supported: `:=`, IF / ELSIF / ELSE, CASE (lists, ranges, ELSE), FOR / WHILE / REPEAT with
 * EXIT, RETURN, function-block calls with named parameters, the standard operators with IEC
 * precedence, the functions ABS, MIN, MAX, LIMIT, SEL, TRUNC and the `X_TO_Y` conversions, an
 * optional leading `VAR … END_VAR` for local variables and function-block instances.
 * The grammar and the deliberate differences from a real controller are listed in README.md.
 *
 * Errors in the source are compile errors (data, with a learner-facing message); a program
 * that compiled can only fail at run time by dividing by zero or by looping too long, and
 * reports that as a fault in the result of `run`.
 */
import { FB_INFO, createFb, isFbType } from './fb';
import type { FbType, FunctionBlock } from './fb';
import { suggestName } from './ladderText';
import { UnknownTagError, coerceTagValue, defaultTagValue } from './tags';
import type { TagTable, TagType, TagValue } from './tags';
import { parseTimeLiteral } from './time';

// ---------------------------------------------------------------- public types

export type StErrorCode =
  | 'syntax' | 'bad-literal' | 'unsupported'
  | 'expected-semicolon' | 'expected-keyword' | 'unclosed-block'
  | 'unknown-identifier' | 'unknown-type' | 'unknown-member' | 'unknown-parameter' | 'unknown-function'
  | 'duplicate-name' | 'type-mismatch' | 'not-assignable' | 'bad-argument' | 'duplicate-case' | 'misplaced-exit'
  | 'write-to-input';

export interface StError {
  /** 1-based line and column in the source. */
  line: number;
  col: number;
  code: StErrorCode;
  /** Learner-facing explanation (zh-TW). */
  message: string;
}

export type StFaultCode = 'div-by-zero' | 'loop-limit' | 'unknown-tag';

export interface StFault {
  code: StFaultCode;
  /** 1-based source line of the statement that failed. */
  line: number;
  /** English explanation for logs and tests; use `describeStFault` for learners. */
  detail: string;
}

export interface StRunResult {
  /** Source lines of the statements (and conditions) executed in this run. */
  lines: ReadonlySet<number>;
  fault: StFault | null;
}

export interface StVariable {
  name: string;
  type: TagType | FbType;
  /** Present value of a plain variable. */
  value?: TagValue;
  /** Inputs and outputs of a function-block instance, e.g. `{ IN, PT, Q, ET }`. */
  members?: Record<string, TagValue>;
}

export interface StProgram {
  readonly source: string;
  /**
   * Execute the program once (one PLC scan). `dtMs` is the time since the previous run; timers
   * measure with it. Never throws for anything the learner wrote: see `fault` in the result.
   */
  run(ctx: { tags: TagTable; dtMs: number }): StRunResult;
  /** Local variables back to their initial values, function blocks to their power-on state. */
  reset(): void;
  /** The variables declared in `VAR … END_VAR`, with their present values. */
  variables(): StVariable[];
  /** Value of a local variable (`'count'`) or of a function-block member (`'tMix.ET'`). */
  getVar(name: string): TagValue | undefined;
}

export interface StCompileOptions {
  /** The controller's tags: every identifier that is not declared in `VAR` must be one of them. */
  tags?: TagTable;
  /** Loop iterations allowed in one run before the program is stopped with a `loop-limit` fault. Default 10 000. */
  maxLoopIterations?: number;
}

export type StCompileResult =
  | { ok: true; program: StProgram; /** Things that compile but are probably mistakes. */ warnings: StError[] }
  | { ok: false; errors: StError[] };

// ---------------------------------------------------------------- lexer

type TokKind = 'id' | 'int' | 'real' | 'time' | 'op' | 'eof';
interface Tok { k: TokKind; text: string; up: string; line: number; col: number; end: number; value: number }

class StSyntaxError {
  constructor(readonly error: StError) {}
}

const OPS = [':=', '=>', '<=', '>=', '<>', '..', '**', '==', '!=', '&&', '||', '+', '-', '*', '/', '(', ')', ';', ',', ':', '.', '<', '>', '=', '&', '!', '|', '[', ']', '{', '}', '^'];

function lex(source: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  const n = source.length;
  const fail = (code: StErrorCode, message: string, at = i): never => {
    throw new StSyntaxError({ line, col: at - lineStart + 1, code, message });
  };
  const push = (k: TokKind, start: number, value = 0): void => {
    const text = source.slice(start, i);
    toks.push({ k, text, up: text.toUpperCase(), line, col: start - lineStart + 1, end: i - lineStart + 1, value });
  };
  const isDigit = (c: string): boolean => c >= '0' && c <= '9';
  const isIdStart = (c: string): boolean => /[A-Za-z_]/.test(c);
  const isIdPart = (c: string): boolean => /[A-Za-z0-9_]/.test(c);
  while (i < n) {
    const c = source[i];
    if (c === '\n') { i++; line++; lineStart = i; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\u3000' || c === '\ufeff') { i++; continue; }
    if (c === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i++; continue; }
    if ((c === '(' && source[i + 1] === '*') || (c === '/' && source[i + 1] === '*')) {
      const close = c === '(' ? '*)' : '*/';
      const startLine = line;
      const startCol = i - lineStart + 1;
      const endAt = source.indexOf(close, i + 2);
      if (endAt < 0) throw new StSyntaxError({ line: startLine, col: startCol, code: 'syntax', message: `註解沒有結束：少了「${close}」。` });
      for (let k = i; k < endAt; k++) if (source[k] === '\n') { line++; lineStart = k + 1; }
      i = endAt + 2;
      continue;
    }
    const start = i;
    if (isIdStart(c)) {
      while (i < n && isIdPart(source[i])) i++;
      const word = source.slice(start, i).toUpperCase();
      if ((word === 'T' || word === 'TIME') && source[i] === '#') {
        i++;
        if (source[i] === '-') i++;
        while (i < n && /[A-Za-z0-9_.]/.test(source[i])) i++;
        const ms = parseTimeLiteral(source.slice(start, i));
        if (ms === null) fail('bad-literal', `時間常數「${source.slice(start, i)}」的寫法不對。請寫成 T#5s、T#500ms、T#1m30s 這種形式。`, start);
        push('time', start, ms ?? 0);
        continue;
      }
      push('id', start);
      continue;
    }
    if (c === '%') { // direct address such as %I0.0 or %QW2: resolved through the tag table
      i++;
      while (i < n && /[A-Za-z0-9.]/.test(source[i])) i++;
      if (i - start < 3) fail('syntax', '「%」後面要接位址，例如 %I0.0。', start);
      push('id', start);
      continue;
    }
    if (isDigit(c)) {
      while (i < n && (isDigit(source[i]) || source[i] === '_')) i++;
      if (source[i] === '#') { // based integer: 16#FF, 2#1010, 8#17
        const base = Number(source.slice(start, i).replace(/_/g, ''));
        i++;
        const ds = i;
        while (i < n && /[A-Za-z0-9_]/.test(source[i])) i++;
        const digits = source.slice(ds, i).replace(/_/g, '');
        const ok = (base === 2 && /^[01]+$/.test(digits)) || (base === 8 && /^[0-7]+$/.test(digits)) || (base === 16 && /^[0-9A-Fa-f]+$/.test(digits));
        if (!ok) fail('bad-literal', `數字「${source.slice(start, i)}」的寫法不對。進位制常數請寫成 2#1010、8#17 或 16#FF。`, start);
        push('int', start, parseInt(digits, base));
        continue;
      }
      let real = false;
      if (source[i] === '.' && isDigit(source[i + 1] ?? '')) { // "1..3" is a range, not a real
        real = true;
        i++;
        while (i < n && (isDigit(source[i]) || source[i] === '_')) i++;
      }
      if ((source[i] === 'e' || source[i] === 'E') && (isDigit(source[i + 1] ?? '') || ((source[i + 1] === '+' || source[i + 1] === '-') && isDigit(source[i + 2] ?? '')))) {
        real = true;
        i += 2;
        while (i < n && isDigit(source[i])) i++;
      }
      if (i < n && isIdStart(source[i])) {
        while (i < n && isIdPart(source[i])) i++;
        const text = source.slice(start, i);
        if (parseTimeLiteral(text) !== null) fail('bad-literal', `時間常數要加上 T#：請把「${text}」寫成 T#${text}。`, start);
        fail('bad-literal', `「${text}」不是合法的數字，也不能當作名稱（名稱不能用數字開頭）。`, start);
      }
      push(real ? 'real' : 'int', start, Number(source.slice(start, i).replace(/_/g, '')));
      continue;
    }
    if (c === "'" || c === '"') fail('unsupported', '這個模擬器的 ST 不支援字串。');
    const op = OPS.find((o) => source.startsWith(o, i));
    if (!op) fail('syntax', `程式裡不能出現字元「${c}」。`);
    i += op!.length;
    push('op', start);
  }
  toks.push({ k: 'eof', text: '', up: '', line, col: i - lineStart + 1, end: i - lineStart + 1, value: 0 });
  return toks;
}

// ---------------------------------------------------------------- syntax tree

type BinOp = 'OR' | 'XOR' | 'AND' | '=' | '<>' | '<' | '>' | '<=' | '>=' | '+' | '-' | '*' | '/' | 'MOD';

type Expr =
  | { k: 'lit'; ty: TagType; v: TagValue; int: boolean; tok: Tok }
  | { k: 'var'; tok: Tok }
  | { k: 'member'; tok: Tok; field: Tok }
  | { k: 'un'; op: 'NOT' | 'NEG'; e: Expr; tok: Tok }
  | { k: 'bin'; op: BinOp; a: Expr; b: Expr; tok: Tok }
  | { k: 'call'; tok: Tok; args: Expr[]; named: Tok | null };

interface FbParam { name: Tok; out: boolean; value: Expr }
interface CaseLabel { lo: number; hi: number; tok: Tok }

type Stmt =
  | { k: 'assign'; target: Expr; value: Expr; tok: Tok }
  | { k: 'fbcall'; tok: Tok; params: FbParam[] }
  | { k: 'if'; branches: { cond: Expr; body: Stmt[]; tok: Tok }[]; otherwise: Stmt[] | null; tok: Tok }
  | { k: 'case'; sel: Expr; arms: { labels: CaseLabel[]; body: Stmt[] }[]; otherwise: Stmt[] | null; tok: Tok }
  | { k: 'for'; v: Expr; from: Expr; to: Expr; by: Expr | null; body: Stmt[]; tok: Tok }
  | { k: 'while'; cond: Expr; body: Stmt[]; tok: Tok }
  | { k: 'repeat'; cond: Expr; body: Stmt[]; tok: Tok }
  | { k: 'exit'; tok: Tok }
  | { k: 'return'; tok: Tok };

interface Decl { name: Tok; type: Tok; init: Expr | null }

const SCALAR_TYPES: readonly TagType[] = ['BOOL', 'INT', 'DINT', 'REAL', 'TIME'];
const isScalarType = (s: string): s is TagType => (SCALAR_TYPES as readonly string[]).includes(s);
const KEYWORDS = new Set([
  'IF', 'THEN', 'ELSIF', 'ELSE', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'BY', 'DO', 'END_FOR', 'WHILE', 'END_WHILE',
  'REPEAT', 'UNTIL', 'END_REPEAT', 'EXIT', 'RETURN', 'VAR', 'END_VAR', 'PROGRAM', 'END_PROGRAM', 'NOT', 'AND', 'OR', 'XOR', 'MOD', 'TRUE', 'FALSE',
]);
const BLOCK_END: Record<string, string> = { IF: 'END_IF', CASE: 'END_CASE', FOR: 'END_FOR', WHILE: 'END_WHILE', REPEAT: 'END_REPEAT' };
const TYPE_HELP = '可以用的型別：BOOL、INT、DINT、REAL、TIME，以及功能塊 TON、TOF、TP、CTU、CTD、CTUD、R_TRIG、F_TRIG、SR、RS。';

// ---------------------------------------------------------------- parser

class Parser {
  private i = 0;
  private elseIf = false;
  constructor(private readonly toks: Tok[]) {}

  private peek(o = 0): Tok { return this.toks[Math.min(this.i + o, this.toks.length - 1)]; }
  private next(): Tok { const t = this.peek(); if (this.i < this.toks.length - 1) this.i++; return t; }
  private prev(): Tok { return this.toks[Math.max(0, this.i - 1)]; }
  private isOp(text: string, o = 0): boolean { const t = this.peek(o); return t.k === 'op' && t.text === text; }
  private isKw(up: string, o = 0): boolean { const t = this.peek(o); return t.k === 'id' && t.up === up; }
  private fail(tok: Tok, code: StErrorCode, message: string): never {
    throw new StSyntaxError({ line: tok.line, col: tok.col, code, message });
  }
  /** Error placed where the missing token belongs: right after the previous token. */
  private failAfterPrev(code: StErrorCode, message: string): never {
    const p = this.prev();
    throw new StSyntaxError({ line: p.line, col: p.end, code, message });
  }
  private show(t: Tok): string { return t.k === 'eof' ? '程式結尾' : `「${t.text}」`; }

  /** Operators borrowed from other languages get their own explanation. */
  private foreignOp(t: Tok): void {
    if (t.k !== 'op') return;
    const msg: Record<string, string> = {
      '==': 'ST 的「等於」比較寫成「=」，不是「==」。',
      '!=': 'ST 的「不等於」寫成「<>」，不是「!=」。',
      '&&': 'ST 的邏輯且寫成 AND（或 &），不是「&&」。',
      '||': 'ST 的邏輯或寫成 OR，不是「||」。',
      '|': 'ST 的邏輯或寫成 OR，不是「|」。',
      '!': 'ST 的邏輯反相寫成 NOT，不是「!」。',
      '{': 'ST 不用大括號：區塊用 THEN … END_IF、DO … END_FOR 這類關鍵字包起來。',
      '}': 'ST 不用大括號：區塊用 THEN … END_IF、DO … END_FOR 這類關鍵字包起來。',
      '**': '這個模擬器的 ST 不支援次方運算「**」。',
      '[': '這個模擬器的 ST 不支援陣列。',
      '^': '這個模擬器的 ST 不支援指標。',
    };
    if (msg[t.text]) this.fail(t, t.text === '**' || t.text === '[' || t.text === '^' ? 'unsupported' : 'syntax', msg[t.text]);
  }

  private expectKw(up: string, what: string): Tok {
    if (this.isKw(up)) return this.next();
    const t = this.peek();
    this.foreignOp(t);
    if (t.k === 'op' && t.text === ':=') this.fail(t, 'syntax', '條件裡的比較要用「=」；「:=」是把值指定給變數。');
    const message = `${what}後面要接 ${up}，這裡卻是${this.show(t)}。`;
    if (t.line > this.prev().line || t.k === 'eof') this.failAfterPrev('expected-keyword', `${what}後面少了 ${up}。`);
    return this.fail(t, 'expected-keyword', message);
  }

  private expectOp(text: string, message: string): Tok {
    if (this.isOp(text)) return this.next();
    const t = this.peek();
    this.foreignOp(t);
    if (t.line > this.prev().line || t.k === 'eof') this.failAfterPrev('syntax', message);
    return this.fail(t, 'syntax', `${message}（這裡是${this.show(t)}）`);
  }

  private semicolon(): void {
    if (this.isOp(';')) { this.next(); return; }
    const t = this.peek();
    this.foreignOp(t);
    if (t.k === 'op' && t.text === ':=') this.fail(t, 'syntax', '一個敘述只能有一個「:=」。如果要比較是否相等，請用「=」。');
    this.failAfterPrev('expected-semicolon', '這個敘述的結尾少了分號「;」。');
  }

  parseProgram(): { decls: Decl[]; body: Stmt[] } {
    const decls: Decl[] = [];
    let wrapped = false;
    if (this.isKw('PROGRAM')) {
      this.next();
      const name = this.next();
      if (name.k !== 'id' || KEYWORDS.has(name.up)) this.fail(name, 'syntax', 'PROGRAM 後面要接程式名稱。');
      if (this.isOp(';')) this.next();
      wrapped = true;
    }
    for (;;) {
      const t = this.peek();
      if (t.k === 'id' && /^VAR_/.test(t.up)) this.fail(t, 'unsupported', `這個模擬器只支援 VAR … END_VAR 區塊，不支援 ${t.up}。`);
      if (!this.isKw('VAR')) break;
      const open = this.next();
      const mod = this.peek();
      if (mod.k === 'id' && (mod.up === 'CONSTANT' || mod.up === 'RETAIN' || mod.up === 'PERSISTENT')) this.fail(mod, 'unsupported', `這個模擬器的 VAR 區塊不支援 ${mod.up}。`);
      while (!this.isKw('END_VAR')) {
        if (this.peek().k === 'eof') this.fail(open, 'unclosed-block', 'VAR 區塊沒有結束：少了 END_VAR。');
        const names: Tok[] = [];
        for (;;) {
          const name = this.next();
          if (name.k !== 'id') this.fail(name, 'syntax', `這裡應該是變數名稱，卻是${this.show(name)}。VAR 區塊裡每一行的格式是「名稱 : 型別;」。`);
          if (KEYWORDS.has(name.up)) this.fail(name, 'syntax', `「${name.text}」是保留字，不能當變數名稱。${name.up in BLOCK_END || name.up.startsWith('END_') ? '是不是忘了寫 END_VAR？' : ''}`);
          if (isScalarType(name.up) || isFbType(name.up)) this.fail(name, 'syntax', `「${name.text}」是型別名稱，不能當變數名稱。`);
          names.push(name);
          if (this.isOp(',')) { this.next(); continue; }
          break;
        }
        this.expectOp(':', '變數名稱後面要接冒號和型別，例如「count : INT;」。');
        const type = this.next();
        if (type.k !== 'id') this.fail(type, 'unknown-type', `這裡應該是型別。${TYPE_HELP}`);
        let init: Expr | null = null;
        if (this.isOp(':=')) { this.next(); init = this.expr(); }
        this.semicolon();
        for (const name of names) decls.push({ name, type, init });
      }
      this.next();
      if (this.isOp(';')) this.next();
    }
    const body = this.statements(null);
    if (wrapped && this.isKw('END_PROGRAM')) { this.next(); if (this.isOp(';')) this.next(); }
    const end = this.peek();
    if (end.k !== 'eof') {
      if (end.k === 'id' && end.up === 'VAR') this.fail(end, 'syntax', 'VAR 區塊要放在程式的最前面。');
      if (end.k === 'id' && Object.values(BLOCK_END).includes(end.up)) this.fail(end, 'syntax', `多了一個 ${end.up}：前面沒有對應的 ${Object.keys(BLOCK_END).find((k) => BLOCK_END[k] === end.up)}。`);
      if (end.k === 'id' && (end.up === 'ELSE' || end.up === 'ELSIF')) this.fail(end, 'syntax', `${end.up} 只能出現在 IF … END_IF 裡面。`);
      if (end.k === 'id' && end.up === 'UNTIL') this.fail(end, 'syntax', 'UNTIL 只能出現在 REPEAT … END_REPEAT 裡面。');
      this.fail(end, 'syntax', `這裡不應該出現${this.show(end)}。`);
    }
    return { decls, body };
  }

  /** Statements up to (not including) a token that closes the enclosing block. */
  private statements(block: 'IF' | 'CASE' | 'FOR' | 'WHILE' | 'REPEAT' | null): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      const t = this.peek();
      if (t.k === 'eof') return out;
      if (t.k === 'id') {
        if (t.up.startsWith('END_') && KEYWORDS.has(t.up)) return out;
        if (t.up === 'ELSE' || t.up === 'ELSIF' || t.up === 'UNTIL') return out;
      }
      if (block === 'CASE' && (t.k === 'int' || (t.k === 'op' && t.text === '-' && this.peek(1).k === 'int'))) return out;
      const s = this.statement();
      if (s) out.push(s);
    }
  }

  private closeBlock(open: Tok, kw: string): void {
    const want = BLOCK_END[kw];
    if (this.isKw(want)) { this.next(); if (this.isOp(';')) this.next(); return; }
    const t = this.peek();
    const hint = kw === 'IF' && this.elseIf ? '（提示：「ELSE IF」會開始一個新的 IF，需要自己的 END_IF；通常應該寫成 ELSIF。）' : '';
    if (t.k === 'eof') this.fail(open, 'unclosed-block', `這個 ${kw} 沒有結束：少了 ${want}。${hint}`);
    this.fail(t, 'unclosed-block', `這裡應該是 ${want}（對應第 ${open.line} 行的 ${kw}），卻是${this.show(t)}。${hint}`);
  }

  private statement(): Stmt | null {
    const t = this.peek();
    if (t.k === 'op' && t.text === ';') { this.next(); return null; }
    if (t.k !== 'id') {
      this.foreignOp(t);
      this.fail(t, 'syntax', `這裡應該是一個敘述，例如「變數 := 運算式;」，卻是${this.show(t)}。`);
    }
    switch (t.up) {
      case 'IF': return this.ifStatement();
      case 'CASE': return this.caseStatement();
      case 'FOR': return this.forStatement();
      case 'WHILE': {
        this.next();
        const cond = this.expr();
        this.expectKw('DO', 'WHILE 的條件');
        const body = this.statements('WHILE');
        this.closeBlock(t, 'WHILE');
        return { k: 'while', cond, body, tok: t };
      }
      case 'REPEAT': {
        this.next();
        const body = this.statements('REPEAT');
        if (!this.isKw('UNTIL')) {
          const u = this.peek();
          if (u.k === 'eof') this.fail(t, 'unclosed-block', '這個 REPEAT 沒有結束：少了 UNTIL 條件和 END_REPEAT。');
          this.fail(u, 'unclosed-block', `這裡應該是 UNTIL（對應第 ${t.line} 行的 REPEAT），卻是${this.show(u)}。`);
        }
        this.next();
        const cond = this.expr();
        if (this.isOp(';')) this.next();
        this.closeBlock(t, 'REPEAT');
        return { k: 'repeat', cond, body, tok: t };
      }
      case 'EXIT': this.next(); this.semicolon(); return { k: 'exit', tok: t };
      case 'RETURN': this.next(); this.semicolon(); return { k: 'return', tok: t };
      case 'VAR': return this.fail(t, 'syntax', 'VAR 區塊要放在程式的最前面。');
      case 'THEN': case 'DO': case 'OF': case 'TO': case 'BY':
        return this.fail(t, 'syntax', `${t.up} 不能單獨出現在這裡。`);
      default:
    }
    if (KEYWORDS.has(t.up)) this.fail(t, 'syntax', `這裡應該是一個敘述，卻是保留字「${t.text}」。`);
    if ((isScalarType(t.up) || isFbType(t.up)) && !this.isOp('(', 1)) this.fail(t, 'syntax', `變數要宣告在程式最前面的 VAR … END_VAR 區塊裡，格式是「名稱 : ${t.up};」。`);
    // assignment or function-block call
    this.next();
    if (this.isOp('(')) return this.fbCall(t);
    let target: Expr = { k: 'var', tok: t };
    if (this.isOp('.')) {
      this.next();
      const field = this.next();
      if (field.k !== 'id') this.fail(field, 'syntax', `「.」後面要接成員名稱，例如 ${t.text}.Q。`);
      target = { k: 'member', tok: t, field };
    }
    const op = this.peek();
    if (op.k === 'op' && op.text === '=') this.fail(op, 'syntax', '把值指定給變數要用「:=」；單獨的「=」是比較。');
    if (op.k === 'op' && op.text === '==') this.fail(op, 'syntax', '把值指定給變數要用「:=」。');
    if (op.k === 'op' && op.text === ':') {
      if (this.peek(1).k === 'id' && (isScalarType(this.peek(1).up) || isFbType(this.peek(1).up))) this.fail(t, 'syntax', '變數要宣告在程式最前面的 VAR … END_VAR 區塊裡。');
      this.fail(op, 'syntax', '指定運算子是「:=」，冒號和等號之間不能有空白，也不能只寫冒號。');
    }
    if (!(op.k === 'op' && op.text === ':=')) {
      this.foreignOp(op);
      if (op.line > t.line || op.k === 'eof') this.failAfterPrev('syntax', `「${t.text}」不是完整的敘述。要指定值請寫「${t.text} := …;」。`);
      this.fail(op, 'syntax', `這裡應該是「:=」，卻是${this.show(op)}。敘述的格式是「變數 := 運算式;」。`);
    }
    this.next();
    const value = this.expr();
    this.semicolon();
    return { k: 'assign', target, value, tok: t };
  }

  private fbCall(name: Tok): Stmt {
    if (isFunctionName(name.up)) this.fail(name, 'syntax', `函式 ${name.up}(…) 會算出一個值，要把結果指定給變數，例如「x := ${name.up}(…);」。`);
    this.next(); // (
    const params: FbParam[] = [];
    if (!this.isOp(')')) {
      for (;;) {
        const p = this.peek();
        const arrow = this.peek(1);
        if (p.k === 'id' && arrow.k === 'op' && (arrow.text === ':=' || arrow.text === '=>')) {
          this.next(); this.next();
          params.push({ name: p, out: arrow.text === '=>', value: this.expr() });
        } else if (p.k === 'id' && arrow.k === 'op' && arrow.text === '=') {
          this.fail(arrow, 'syntax', `功能塊的參數要用「:=」傳入，例如 ${p.text} := …。`);
        } else {
          this.fail(p, 'bad-argument', `呼叫功能塊時要寫出參數名稱，例如 ${name.text}(IN := …, PT := T#5s);`);
        }
        if (this.isOp(',')) { this.next(); continue; }
        break;
      }
    }
    this.expectOp(')', '功能塊呼叫少了右括號「)」。');
    this.semicolon();
    return { k: 'fbcall', tok: name, params };
  }

  private ifStatement(): Stmt {
    const open = this.next();
    const branches: { cond: Expr; body: Stmt[]; tok: Tok }[] = [];
    let cond = this.expr();
    this.expectKw('THEN', 'IF 的條件');
    branches.push({ cond, body: this.statements('IF'), tok: open });
    let otherwise: Stmt[] | null = null;
    for (;;) {
      if (this.isKw('ELSIF')) {
        const tok = this.next();
        cond = this.expr();
        this.expectKw('THEN', 'ELSIF 的條件');
        branches.push({ cond, body: this.statements('IF'), tok });
        continue;
      }
      if (this.isKw('ELSE')) {
        const e = this.next();
        if (otherwise) this.fail(e, 'syntax', '一個 IF 只能有一個 ELSE。');
        if (this.isKw('IF') && this.peek().line === e.line) this.elseIf = true;
        otherwise = this.statements('IF');
        continue;
      }
      break;
    }
    this.closeBlock(open, 'IF');
    return { k: 'if', branches, otherwise, tok: open };
  }

  private caseLabelValue(): { v: number; tok: Tok } {
    const t = this.next();
    if (t.k === 'op' && t.text === '-') {
      const d = this.next();
      if (d.k !== 'int') this.fail(d, 'syntax', 'CASE 的分支值必須是整數常數。');
      return { v: -d.value, tok: t };
    }
    if (t.k !== 'int') this.fail(t, 'syntax', `CASE 的分支值必須是整數常數，例如「1:」、「2, 3:」或「4..6:」，這裡卻是${this.show(t)}。`);
    return { v: t.value, tok: t };
  }

  private caseStatement(): Stmt {
    const open = this.next();
    const sel = this.expr();
    this.expectKw('OF', 'CASE 的運算式');
    const arms: { labels: CaseLabel[]; body: Stmt[] }[] = [];
    let otherwise: Stmt[] | null = null;
    for (;;) {
      const t = this.peek();
      if (t.k === 'int' || (t.k === 'op' && t.text === '-')) {
        const labels: CaseLabel[] = [];
        for (;;) {
          const lo = this.caseLabelValue();
          let hi = lo.v;
          if (this.isOp('..')) { this.next(); hi = this.caseLabelValue().v; }
          labels.push({ lo: lo.v, hi, tok: lo.tok });
          if (this.isOp(',')) { this.next(); continue; }
          break;
        }
        this.expectOp(':', 'CASE 的分支值後面要接冒號「:」。');
        arms.push({ labels, body: this.statements('CASE') });
        continue;
      }
      if (this.isKw('ELSE')) {
        const e = this.next();
        if (otherwise) this.fail(e, 'syntax', '一個 CASE 只能有一個 ELSE。');
        if (this.isOp(':')) this.next();
        otherwise = this.statements('CASE');
        continue;
      }
      break;
    }
    if (!arms.length && !this.isKw('END_CASE') && this.peek().k !== 'eof') {
      this.fail(this.peek(), 'syntax', `CASE … OF 後面要先寫分支值，例如「0:」，這裡卻是${this.show(this.peek())}。`);
    }
    this.closeBlock(open, 'CASE');
    return { k: 'case', sel, arms, otherwise, tok: open };
  }

  private forStatement(): Stmt {
    const open = this.next();
    const name = this.next();
    if (name.k !== 'id' || KEYWORDS.has(name.up)) this.fail(name, 'syntax', 'FOR 後面要接計數變數，例如「FOR i := 1 TO 10 DO」。');
    this.expectOp(':=', 'FOR 的計數變數後面要接「:=」和起始值，例如「FOR i := 1 TO 10 DO」。');
    const from = this.expr();
    this.expectKw('TO', 'FOR 的起始值');
    const to = this.expr();
    let by: Expr | null = null;
    if (this.isKw('BY')) { this.next(); by = this.expr(); }
    this.expectKw('DO', 'FOR 的範圍');
    const body = this.statements('FOR');
    this.closeBlock(open, 'FOR');
    return { k: 'for', v: { k: 'var', tok: name }, from, to, by, body, tok: open };
  }

  // Precedence, lowest first: OR, XOR, AND (&), = <>, < > <= >=, + -, * / MOD, NOT and unary minus.
  private expr(): Expr { return this.binary(0); }

  private static readonly LEVELS: readonly (readonly string[])[] = [['OR'], ['XOR'], ['AND', '&'], ['=', '<>'], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', 'MOD']];

  private binary(level: number): Expr {
    if (level >= Parser.LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      const sym = t.k === 'op' ? t.text : t.k === 'id' ? t.up : '';
      if (!Parser.LEVELS[level].includes(sym) || (t.k === 'id' && !KEYWORDS.has(t.up))) return left;
      this.next();
      const right = this.binary(level + 1);
      left = { k: 'bin', op: (sym === '&' ? 'AND' : sym) as BinOp, a: left, b: right, tok: t };
    }
  }

  private unary(): Expr {
    const t = this.peek();
    if (t.k === 'id' && t.up === 'NOT') { this.next(); return { k: 'un', op: 'NOT', e: this.unary(), tok: t }; }
    if (t.k === 'op' && t.text === '-') { this.next(); return { k: 'un', op: 'NEG', e: this.unary(), tok: t }; }
    if (t.k === 'op' && t.text === '+') { this.next(); return this.unary(); }
    return this.primary();
  }

  private primary(): Expr {
    const t = this.next();
    if (t.k === 'int') {
      if (t.value > 2147483647) this.fail(t, 'bad-literal', `整數「${t.text}」超出 DINT 的範圍（最大 2147483647）。`);
      return { k: 'lit', ty: t.value > 32767 ? 'DINT' : 'INT', v: t.value, int: true, tok: t };
    }
    if (t.k === 'real') return { k: 'lit', ty: 'REAL', v: Math.fround(t.value), int: false, tok: t };
    if (t.k === 'time') return { k: 'lit', ty: 'TIME', v: t.value, int: false, tok: t };
    if (t.k === 'op' && t.text === '(') {
      const e = this.expr();
      this.expectOp(')', '少了右括號「)」。');
      return e;
    }
    if (t.k === 'id') {
      if (t.up === 'TRUE' || t.up === 'FALSE') return { k: 'lit', ty: 'BOOL', v: t.up === 'TRUE', int: false, tok: t };
      if (KEYWORDS.has(t.up)) this.fail(t, 'syntax', `這裡應該是一個值或運算式，卻是保留字「${t.text}」。`);
      if (this.isOp('(')) {
        this.next();
        const args: Expr[] = [];
        let named: Tok | null = null;
        if (!this.isOp(')')) {
          for (;;) {
            if (this.peek().k === 'id' && (this.isOp(':=', 1) || this.isOp('=>', 1))) { named ??= this.peek(1); this.next(); this.next(); }
            args.push(this.expr());
            if (this.isOp(',')) { this.next(); continue; }
            break;
          }
        }
        this.expectOp(')', `函式 ${t.text}(…) 少了右括號「)」。`);
        return { k: 'call', tok: t, args, named };
      }
      if (this.isOp('.')) {
        this.next();
        const field = this.next();
        if (field.k !== 'id') this.fail(field, 'syntax', `「.」後面要接成員名稱，例如 ${t.text}.Q。`);
        return { k: 'member', tok: t, field };
      }
      return { k: 'var', tok: t };
    }
    this.foreignOp(t);
    if (t.k === 'eof') this.failAfterPrev('syntax', '運算式還沒寫完，程式就結束了。');
    return this.fail(t, 'syntax', `這裡應該是一個值或運算式，卻是${this.show(t)}。`);
  }
}

// ---------------------------------------------------------------- compiler

class FaultSignal {
  constructor(readonly fault: StFault) {}
}

interface FbSlot { type: FbType; block: FunctionBlock; inputs: Record<string, TagValue>; last: number }
interface Env { tags: TagTable; vars: TagValue[]; fbs: FbSlot[]; lines: Set<number>; iter: number; maxIter: number; now: number; dt: number }
type Ev = (env: Env) => TagValue;
type Ex = (env: Env) => number; // 0: go on, 1: EXIT, 2: RETURN
/** A checked expression: its type (null after an error, to avoid follow-up errors) and its evaluator. */
interface CExpr { ty: TagType | null; ev: Ev; int: boolean; constant?: TagValue }

type Local =
  | { kind: 'var'; name: string; type: TagType; index: number; initial: TagValue }
  | { kind: 'fb'; name: string; type: FbType; index: number };

const RANK: Partial<Record<TagType, number>> = { INT: 1, DINT: 2, REAL: 3 };
const isNum = (t: TagType | null): boolean => t !== null && RANK[t] !== undefined;
const isInt = (t: TagType | null): boolean => t === 'INT' || t === 'DINT';
const wider = (a: TagType, b: TagType): TagType => ((RANK[a] ?? 0) >= (RANK[b] ?? 0) ? a : b);
const EXIT = 1;
const RETURN = 2;
const BAD: CExpr = { ty: null, ev: () => 0, int: false };

class Compiler {
  readonly errors: StError[] = [];
  readonly warnings: StError[] = [];
  readonly locals = new Map<string, Local>();
  nVars = 0;
  nFbs = 0;
  private loopDepth = 0;

  constructor(private readonly tags: TagTable | undefined) {}

  private err(tok: Tok, code: StErrorCode, message: string): void {
    this.errors.push({ line: tok.line, col: tok.col, code, message });
  }

  declare(decls: Decl[]): void {
    for (const d of decls) {
      const key = d.name.up;
      const typeName = d.type.up;
      if (this.locals.has(key)) { this.err(d.name, 'duplicate-name', `變數「${d.name.text}」重複宣告了。`); continue; }
      if (this.tags?.has(d.name.text)) { this.err(d.name, 'duplicate-name', `「${d.name.text}」已經是 PLC 的標籤，區域變數請換一個名稱。`); continue; }
      if (isFbType(typeName)) {
        if (d.init) this.err(d.init.tok, 'syntax', '功能塊實例不能指定初始值。');
        this.locals.set(key, { kind: 'fb', name: d.name.text, type: typeName, index: this.nFbs++ });
        continue;
      }
      if (!isScalarType(typeName)) {
        this.err(d.type, 'unknown-type', `不支援型別「${d.type.text}」。${TYPE_HELP}`);
        this.locals.set(key, { kind: 'var', name: d.name.text, type: 'INT', index: this.nVars++, initial: 0 });
        continue;
      }
      let initial = defaultTagValue(typeName);
      if (d.init) {
        const c = this.expr(d.init);
        if (c.constant === undefined) { if (c.ty !== null) this.err(d.init.tok, 'syntax', '初始值必須是常數，例如 0、TRUE 或 T#5s。'); }
        else if (this.assignable(typeName, c, d.init.tok, `變數「${d.name.text}」`)) initial = coerceTagValue(typeName, c.constant);
      }
      this.locals.set(key, { kind: 'var', name: d.name.text, type: typeName, index: this.nVars++, initial });
    }
  }

  private names(): string[] {
    return [...[...this.locals.values()].map((l) => l.name), ...(this.tags?.defs().map((d) => d.name) ?? [])];
  }

  private unknown(tok: Tok): void {
    const hint = suggestName(tok.text, this.names());
    const fn = isFunctionName(tok.up) ? `「${tok.text}」是函式，後面要加括號和參數。` : '';
    this.err(tok, 'unknown-identifier', fn || `找不到名稱「${tok.text}」：它不是 PLC 的標籤，也沒有在 VAR 區塊宣告。${hint ? `是不是要寫「${hint}」？` : ''}`);
  }

  /** Can a value of expression `c` be stored in a variable of type `target`? Reports the error if not. */
  private assignable(target: TagType, c: CExpr, tok: Tok, what: string): boolean {
    const from = c.ty;
    if (from === null || from === target) return true;
    if (c.int && (target === 'INT' || target === 'DINT' || target === 'REAL')) {
      if (target === 'INT' && typeof c.constant === 'number' && (c.constant > 32767 || c.constant < -32768)) {
        this.err(tok, 'type-mismatch', `${c.constant} 超出 INT 的範圍（-32768 到 32767），不能指定給${what}。`);
        return false;
      }
      return true;
    }
    if (isNum(from) && isNum(target) && (RANK[from] ?? 0) < (RANK[target] ?? 0)) return true; // implicit widening
    let hint = '';
    if (isNum(from) && isNum(target)) hint = `較大的型別不會自動轉成較小的型別，請用 ${from}_TO_${target}(…) 轉換。`;
    else if (target === 'TIME' && isNum(from)) hint = '時間請寫成 T#5s、T#500ms 這種形式。';
    else if (target === 'BOOL' && isNum(from)) hint = 'BOOL 只能是 TRUE 或 FALSE；如果要判斷數值，請寫比較式，例如「x > 0」。';
    else if (from === 'BOOL' && isNum(target)) hint = '如果需要把 BOOL 當成 0/1，請用 BOOL_TO_INT(…)。';
    else if (from === 'TIME' && isNum(target)) hint = '如果需要毫秒數，請用 TIME_TO_DINT(…)。';
    this.err(tok, 'type-mismatch', `型別不符：不能把 ${from} 的值指定給 ${target} 的${what}。${hint}`);
    return false;
  }

  // ------------------------------------------------------------ variables

  /** Resolve a variable reference to typed read and write accessors. */
  private ref(e: Expr): { ty: TagType; read: Ev; write: ((env: Env, v: TagValue) => void) | null; name: string; why?: string } | null {
    if (e.k === 'var') {
      const local = this.locals.get(e.tok.up);
      if (local?.kind === 'var') {
        const { index, type } = local;
        return { ty: type, name: local.name, read: (env) => env.vars[index], write: (env, v) => { env.vars[index] = coerceTagValue(type, v); } };
      }
      if (local?.kind === 'fb') {
        const out = Object.keys(FB_INFO[local.type].outputs)[0];
        this.err(e.tok, 'type-mismatch', `「${e.tok.text}」是 ${local.type} 功能塊的實例，不能直接當成值。請讀它的輸出，例如 ${e.tok.text}.${out}。`);
        return null;
      }
      const def = this.tags?.def(e.tok.text);
      if (!def) { this.unknown(e.tok); return null; }
      const name = def.name;
      if (def.kind === 'input') {
        return { ty: def.type, name, read: (env) => env.tags.get(name), write: (env, v) => env.tags.set(name, v), why: 'input' };
      }
      return { ty: def.type, name, read: (env) => env.tags.get(name), write: (env, v) => env.tags.set(name, v) };
    }
    if (e.k === 'member') {
      const local = this.locals.get(e.tok.up);
      const field = e.field.up;
      if (local?.kind === 'fb') {
        const info = FB_INFO[local.type];
        const index = local.index;
        const label = `${local.name}.${field}`;
        if (field in info.outputs) {
          return { ty: info.outputs[field], name: label, read: (env) => (env.fbs[index].block as unknown as Record<string, TagValue>)[field], write: null, why: 'fb-output' };
        }
        if (field in info.inputs) {
          return { ty: info.inputs[field], name: label, read: (env) => env.fbs[index].inputs[field], write: null, why: 'fb-input' };
        }
        this.err(e.field, 'unknown-member', `${local.type} 沒有「${e.field.text}」這個成員。可以用的有：${[...Object.keys(info.inputs), ...Object.keys(info.outputs)].join('、')}。`);
        return null;
      }
      if (local) { this.err(e.field, 'unknown-member', `「${e.tok.text}」是一般變數，沒有成員可以讀取。`); return null; }
      const dotted = `${e.tok.text}.${e.field.text}`;
      const def = this.tags?.def(dotted);
      if (def) {
        const name = def.name;
        return { ty: def.type, name, read: (env) => env.tags.get(name), write: (env, v) => env.tags.set(name, v) };
      }
      if (this.tags?.has(e.tok.text)) this.err(e.field, 'unknown-member', `標籤「${e.tok.text}」沒有成員「${e.field.text}」。`);
      else this.unknown(e.tok);
      return null;
    }
    return null;
  }

  // ------------------------------------------------------------ expressions

  expr(e: Expr): CExpr {
    switch (e.k) {
      case 'lit': {
        const v = e.v;
        return { ty: e.ty, ev: () => v, int: e.int, constant: v };
      }
      case 'var': case 'member': {
        const r = this.ref(e);
        return r ? { ty: r.ty, ev: r.read, int: false } : BAD;
      }
      case 'un': return this.unary(e);
      case 'bin': return this.binary(e);
      case 'call': return this.call(e);
    }
  }

  private unary(e: Extract<Expr, { k: 'un' }>): CExpr {
    const a = this.expr(e.e);
    if (a.ty === null) return BAD;
    const ev = a.ev;
    if (e.op === 'NOT') {
      if (a.ty !== 'BOOL') {
        this.err(e.tok, 'type-mismatch', `NOT 只能用在 BOOL，這裡是 ${a.ty}。NOT 的優先順序比比較運算高：要反轉一個比較請加括號，例如 NOT (x > 5)。`);
        return BAD;
      }
      return { ty: 'BOOL', ev: (env) => !ev(env), int: false, constant: a.constant === undefined ? undefined : !a.constant };
    }
    if (a.ty === 'BOOL') {
      this.err(e.tok, 'type-mismatch', '負號不能用在 BOOL。要反相請用 NOT。');
      return BAD;
    }
    const ty = a.ty;
    if (typeof a.constant === 'number') {
      const v = (a.int ? -a.constant : coerceTagValue(ty, -a.constant)) as number;
      return { ty: a.int && v >= -32768 && v <= 32767 ? 'INT' : ty, ev: () => v, int: a.int, constant: v };
    }
    return { ty, ev: (env) => coerceTagValue(ty, -(ev(env) as number)), int: false };
  }

  private binary(e: Extract<Expr, { k: 'bin' }>): CExpr {
    const a = this.expr(e.a);
    const b = this.expr(e.b);
    if (a.ty === null || b.ty === null) return BAD;
    const ea = a.ev;
    const eb = b.ev;
    const { op, tok } = e;
    const line = tok.line;
    const mismatch = (need: string): CExpr => {
      this.err(tok, 'type-mismatch', `運算子 ${op} ${need}，這裡是 ${a.ty} ${op} ${b.ty}。`);
      return BAD;
    };
    if (op === 'AND' || op === 'OR' || op === 'XOR') {
      if (a.ty !== 'BOOL' || b.ty !== 'BOOL') return mismatch('的兩邊都必須是 BOOL（數值請先比較，例如「x > 0」）');
      if (op === 'AND') return { ty: 'BOOL', int: false, ev: (env) => { const x = ea(env); const y = eb(env); return Boolean(x) && Boolean(y); } };
      if (op === 'OR') return { ty: 'BOOL', int: false, ev: (env) => { const x = ea(env); const y = eb(env); return Boolean(x) || Boolean(y); } };
      return { ty: 'BOOL', int: false, ev: (env) => Boolean(ea(env)) !== Boolean(eb(env)) };
    }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const bothNum = isNum(a.ty) && isNum(b.ty);
      const bothTime = a.ty === 'TIME' && b.ty === 'TIME';
      const bothBool = a.ty === 'BOOL' && b.ty === 'BOOL' && (op === '=' || op === '<>');
      if (!bothNum && !bothTime && !bothBool) {
        if ((a.ty === 'TIME' && isNum(b.ty)) || (b.ty === 'TIME' && isNum(a.ty))) {
          this.err(tok, 'type-mismatch', `TIME 不能直接和數字比較（${a.ty} ${op} ${b.ty}）。時間請寫成 T#5s、T#500ms 這種形式。`);
          return BAD;
        }
        if (a.ty === 'BOOL' && b.ty === 'BOOL') return mismatch('不能比較 BOOL 的大小');
        return mismatch('的兩邊型別必須相容');
      }
      switch (op) {
        case '=': return { ty: 'BOOL', int: false, ev: (env) => ea(env) === eb(env) };
        case '<>': return { ty: 'BOOL', int: false, ev: (env) => ea(env) !== eb(env) };
        case '<': return { ty: 'BOOL', int: false, ev: (env) => (ea(env) as number) < (eb(env) as number) };
        case '>': return { ty: 'BOOL', int: false, ev: (env) => (ea(env) as number) > (eb(env) as number) };
        case '<=': return { ty: 'BOOL', int: false, ev: (env) => (ea(env) as number) <= (eb(env) as number) };
        default: return { ty: 'BOOL', int: false, ev: (env) => (ea(env) as number) >= (eb(env) as number) };
      }
    }
    // arithmetic
    let ty: TagType;
    if (isNum(a.ty) && isNum(b.ty)) ty = wider(a.ty, b.ty);
    else if (a.ty === 'TIME' && b.ty === 'TIME' && (op === '+' || op === '-')) ty = 'TIME';
    else if (a.ty === 'TIME' && isNum(b.ty) && (op === '*' || op === '/')) ty = 'TIME';
    else if (isNum(a.ty) && b.ty === 'TIME' && op === '*') ty = 'TIME';
    else if (a.ty === 'BOOL' || b.ty === 'BOOL') return mismatch('不能用在 BOOL（邏輯運算請用 AND、OR、NOT）');
    else return mismatch('不能這樣混用 TIME 和數值');
    if (op === 'MOD' && !(isInt(a.ty) && isInt(b.ty))) return mismatch('只能用在整數（INT、DINT）');
    const integer = isInt(a.ty) && isInt(b.ty);
    const num = (f: (x: number, y: number) => number): CExpr => ({ ty, int: false, ev: (env) => coerceTagValue(ty, f(ea(env) as number, eb(env) as number)) });
    switch (op) {
      case '+': return num((x, y) => x + y);
      case '-': return num((x, y) => x - y);
      case '*': return num((x, y) => x * y);
      default: {
        const mod = op === 'MOD';
        return {
          ty, int: false,
          ev: (env) => {
            const x = ea(env) as number;
            const y = eb(env) as number;
            if (y === 0) throw new FaultSignal({ code: 'div-by-zero', line, detail: `${mod ? 'MOD' : 'division'} by zero` });
            return coerceTagValue(ty, mod ? x % y : integer ? Math.trunc(x / y) : x / y);
          },
        };
      }
    }
  }

  private call(e: Extract<Expr, { k: 'call' }>): CExpr {
    const name = e.tok.up;
    const args = e.args.map((a) => this.expr(a));
    const conv = CONVERSION.exec(name);
    const inst = this.locals.get(name);
    if (inst?.kind === 'fb') {
      const out = Object.keys(FB_INFO[inst.type].outputs)[0];
      this.err(e.tok, 'bad-argument', `功能塊「${e.tok.text}」不能寫在運算式裡。請把呼叫單獨寫成一個敘述「${e.tok.text}(…);」，再用 ${e.tok.text}.${out} 讀結果。`);
      return BAD;
    }
    if (e.named) {
      this.err(e.named, 'unsupported', `函式的參數請依順序直接寫，例如 ${name}(a, b)，不要寫參數名稱。`);
      return BAD;
    }
    if (!conv && !isFunctionName(name)) {
      const hint = suggestName(e.tok.text, Object.keys(FUNCTIONS));
      this.err(e.tok, 'unknown-function', `沒有「${e.tok.text}」這個函式。${hint ? `是不是要寫 ${hint}？` : '可以用的函式：ABS、MIN、MAX、LIMIT、SEL、TRUNC 和型別轉換（例如 INT_TO_REAL）。'}`);
      return BAD;
    }
    if (args.some((a) => a.ty === null)) return BAD;
    const tys = args.map((a) => a.ty as TagType);
    const evs = args.map((a) => a.ev);
    const bad = (message: string): CExpr => { this.err(e.tok, 'bad-argument', message); return BAD; };
    if (conv) {
      const to = conv[2] as TagType;
      if (args.length !== 1) return bad(`${name}(…) 需要 1 個參數。`);
      if (conv[1] && conv[1] !== tys[0] && !(isNum(tys[0]) && isNum(conv[1] as TagType) && (RANK[tys[0]] ?? 0) <= (RANK[conv[1] as TagType] ?? 0))) {
        return bad(`${name}(…) 的參數必須是 ${conv[1]}，這裡是 ${tys[0]}。${tys[0] === to ? `這個值已經是 ${to}，不需要轉換。` : `可以改用 ${tys[0]}_TO_${to}(…)。`}`);
      }
      const ev = evs[0];
      return { ty: to, int: false, ev: (env) => { const v = ev(env); return coerceTagValue(to, typeof v === 'boolean' && to !== 'BOOL' ? (v ? 1 : 0) : v); } };
    }
    const fn = FUNCTIONS[name];
    if (args.length < fn.min || args.length > fn.max) {
      return bad(`${name}(…) 需要 ${fn.min === fn.max ? fn.min : `至少 ${fn.min}`} 個參數，這裡給了 ${args.length} 個。用法：${fn.usage}`);
    }
    const valueArgs = name === 'SEL' ? tys.slice(1) : tys;
    if (name === 'SEL' && tys[0] !== 'BOOL') return bad(`SEL 的第一個參數必須是 BOOL。用法：${fn.usage}`);
    let ty: TagType;
    if (valueArgs.every(isNum)) ty = valueArgs.reduce(wider);
    else if (valueArgs.every((t) => t === 'TIME') && fn.time) ty = 'TIME';
    else if (name === 'SEL' && valueArgs.every((t) => t === 'BOOL')) ty = 'BOOL';
    else return bad(`${name}(…) 的參數型別不對（${tys.join('、')}）。用法：${fn.usage}`);
    if (name === 'TRUNC') ty = 'DINT';
    const impl = fn.impl;
    return { ty, int: false, ev: (env) => coerceTagValue(ty, impl(evs.map((f) => f(env)))) };
  }

  // ------------------------------------------------------------ statements

  block(stmts: Stmt[]): Ex {
    const list = stmts.map((s) => this.stmt(s));
    if (list.length === 1) return list[0];
    return (env) => {
      for (let i = 0; i < list.length; i++) { const s = list[i](env); if (s) return s; }
      return 0;
    };
  }

  private cond(e: Expr, what: string): Ev {
    const c = this.expr(e);
    if (c.ty !== null && c.ty !== 'BOOL') {
      this.err(e.tok, 'type-mismatch', `${what}的條件必須是 BOOL，這裡是 ${c.ty}。是不是少了比較，例如「… > 0」？`);
    }
    return c.ev;
  }

  private intExpr(e: Expr, what: string): Ev {
    const c = this.expr(e);
    if (c.ty !== null && !isInt(c.ty)) this.err(e.tok, 'type-mismatch', `${what}必須是整數（INT 或 DINT），這裡是 ${c.ty}。`);
    return c.ev;
  }

  private stmt(s: Stmt): Ex {
    const line = s.tok.line;
    switch (s.k) {
      case 'assign': {
        const value = this.expr(s.value);
        const target = this.ref(s.target);
        if (!target) return () => 0;
        if (!target.write) {
          const inst = s.target.tok.text;
          this.err(s.target.tok, 'not-assignable', target.why === 'fb-output'
            ? `「${target.name}」是功能塊的輸出，只能讀取，不能指定。`
            : `功能塊的輸入要在呼叫時傳入，例如「${inst}(${(s.target as Extract<Expr, { k: 'member' }>).field.up} := …);」。`);
          return () => 0;
        }
        if (target.why === 'input') {
          this.warnings.push({ line, col: s.target.tok.col, code: 'write-to-input', message: `「${target.name}」是輸入標籤：程式寫入的值在下一次掃描開始時就會被實體輸入蓋掉。` });
        }
        this.assignable(target.ty, value, s.value.tok, `「${target.name}」`);
        const write = target.write;
        const ev = value.ev;
        return (env) => { env.lines.add(line); write(env, ev(env)); return 0; };
      }
      case 'fbcall': return this.fbCall(s);
      case 'if': {
        const branches = s.branches.map((b) => ({ line: b.tok.line, cond: this.cond(b.cond, b.tok.up), body: this.block(b.body) }));
        const otherwise = s.otherwise ? this.block(s.otherwise) : null;
        return (env) => {
          for (let i = 0; i < branches.length; i++) {
            const b = branches[i];
            env.lines.add(b.line);
            if (b.cond(env)) return b.body(env);
          }
          return otherwise ? otherwise(env) : 0;
        };
      }
      case 'case': {
        const sel = this.intExpr(s.sel, 'CASE 的運算式');
        const seen: CaseLabel[] = [];
        const arms = s.arms.map((arm) => {
          for (const l of arm.labels) {
            if (l.lo > l.hi) this.err(l.tok, 'syntax', `範圍「${l.lo}..${l.hi}」的起點比終點大。`);
            const clash = seen.find((o) => l.lo <= o.hi && o.lo <= l.hi);
            if (clash) this.err(l.tok, 'duplicate-case', `CASE 的分支值 ${l.lo === l.hi ? l.lo : `${l.lo}..${l.hi}`} 和第 ${clash.tok.line} 行的分支重複了。`);
            seen.push(l);
          }
          return { labels: arm.labels.map((l) => ({ lo: l.lo, hi: l.hi, line: l.tok.line })), body: this.block(arm.body) };
        });
        const otherwise = s.otherwise ? this.block(s.otherwise) : null;
        return (env) => {
          env.lines.add(line);
          const v = sel(env) as number;
          for (let i = 0; i < arms.length; i++) {
            const labels = arms[i].labels;
            for (let k = 0; k < labels.length; k++) {
              if (v >= labels[k].lo && v <= labels[k].hi) { env.lines.add(labels[k].line); return arms[i].body(env); }
            }
          }
          return otherwise ? otherwise(env) : 0;
        };
      }
      case 'for': {
        const v = this.ref(s.v);
        if (v && !isInt(v.ty)) this.err(s.v.tok, 'type-mismatch', `FOR 的計數變數必須是整數（INT 或 DINT），「${v.name}」是 ${v.ty}。`);
        if (v && !v.write) this.err(s.v.tok, 'not-assignable', 'FOR 的計數變數必須是可以寫入的變數。');
        const from = this.intExpr(s.from, 'FOR 的起始值');
        const to = this.intExpr(s.to, 'FOR 的終止值');
        const by = s.by ? this.intExpr(s.by, 'FOR 的 BY 間隔') : null;
        this.loopDepth++;
        const body = this.block(s.body);
        this.loopDepth--;
        if (!v || !v.write) return () => 0;
        const read = v.read;
        const write = v.write;
        return (env) => {
          env.lines.add(line);
          const end = to(env) as number;
          const step = by ? (by(env) as number) : 1;
          write(env, from(env));
          for (;;) {
            const i = read(env) as number;
            if (step >= 0 ? i > end : i < end) return 0;
            if (++env.iter > env.maxIter) throw new FaultSignal({ code: 'loop-limit', line, detail: `more than ${env.maxIter} loop iterations in one scan` });
            const r = body(env);
            if (r === EXIT) return 0;
            if (r === RETURN) return RETURN;
            write(env, (read(env) as number) + step);
          }
        };
      }
      case 'while': case 'repeat': {
        const cond = this.cond(s.cond, s.k === 'while' ? 'WHILE' : 'UNTIL');
        this.loopDepth++;
        const body = this.block(s.body);
        this.loopDepth--;
        const untilFirst = s.k === 'repeat';
        return (env) => {
          env.lines.add(line);
          for (;;) {
            if (!untilFirst && !cond(env)) return 0;
            if (++env.iter > env.maxIter) throw new FaultSignal({ code: 'loop-limit', line, detail: `more than ${env.maxIter} loop iterations in one scan` });
            const r = body(env);
            if (r === EXIT) return 0;
            if (r === RETURN) return RETURN;
            if (untilFirst && cond(env)) return 0;
          }
        };
      }
      case 'exit':
        if (this.loopDepth === 0) this.err(s.tok, 'misplaced-exit', 'EXIT 只能用在 FOR、WHILE 或 REPEAT 迴圈裡面。');
        return (env) => { env.lines.add(line); return EXIT; };
      case 'return':
        return (env) => { env.lines.add(line); return RETURN; };
    }
  }

  private fbCall(s: Extract<Stmt, { k: 'fbcall' }>): Ex {
    const local = this.locals.get(s.tok.up);
    const line = s.tok.line;
    if (!local || local.kind !== 'fb') {
      for (const p of s.params) this.expr(p.value);
      if (local || this.tags?.has(s.tok.text)) this.err(s.tok, 'bad-argument', `「${s.tok.text}」不是功能塊，不能用括號呼叫。`);
      else if (isFbType(s.tok.up)) this.err(s.tok, 'bad-argument', `${s.tok.up} 是功能塊的型別。請先在 VAR 區塊宣告一個實例（例如「t1 : ${s.tok.up};」），再呼叫 t1(…)。`);
      else this.unknown(s.tok);
      return () => 0;
    }
    const info = FB_INFO[local.type];
    const index = local.index;
    const ins: { name: string; ev: Ev; type: TagType }[] = [];
    const outs: { name: string; write: (env: Env, v: TagValue) => void }[] = [];
    const used = new Set<string>();
    for (const p of s.params) {
      const name = p.name.up;
      if (used.has(name)) { this.err(p.name, 'bad-argument', `參數 ${name} 寫了兩次。`); continue; }
      used.add(name);
      if (p.out) {
        const target = this.ref(p.value);
        if (!(name in info.outputs)) {
          this.err(p.name, 'unknown-parameter', `${local.type} 沒有輸出「${p.name.text}」。輸出有：${Object.keys(info.outputs).join('、')}。${name in info.inputs ? `${name} 是輸入，請用「${name} := …」。` : ''}`);
          continue;
        }
        if (p.value.k !== 'var' && p.value.k !== 'member') { this.err(p.value.tok, 'not-assignable', '「=>」的右邊必須是用來接收輸出的變數。'); continue; }
        if (!target) continue;
        if (!target.write) { this.err(p.value.tok, 'not-assignable', `「${target.name}」不能寫入。`); continue; }
        if (this.assignable(target.ty, { ty: info.outputs[name], ev: BAD.ev, int: false }, p.value.tok, `「${target.name}」`)) outs.push({ name, write: target.write });
        continue;
      }
      const value = this.expr(p.value);
      if (!(name in info.inputs)) {
        this.err(p.name, 'unknown-parameter', `${local.type} 沒有輸入「${p.name.text}」。輸入有：${Object.keys(info.inputs).join('、')}。${name in info.outputs ? `${name} 是輸出，請在呼叫後用 ${local.name}.${name} 讀取。` : ''}`);
        continue;
      }
      const type = info.inputs[name];
      if (this.assignable(type, value, p.value.tok, `參數 ${name}`)) ins.push({ name, ev: value.ev, type });
    }
    return (env) => {
      env.lines.add(line);
      const slot = env.fbs[index];
      for (let i = 0; i < ins.length; i++) slot.inputs[ins[i].name] = coerceTagValue(ins[i].type, ins[i].ev(env));
      // Timers measure the time since this instance was last called, like a block that reads the system clock.
      const dt = Number.isNaN(slot.last) ? env.dt : env.now - slot.last;
      slot.last = env.now;
      (slot.block as unknown as { update(inputs: Record<string, TagValue>, dtMs: number): unknown }).update(slot.inputs, dt);
      for (let i = 0; i < outs.length; i++) outs[i].write(env, (slot.block as unknown as Record<string, TagValue>)[outs[i].name]);
      return 0;
    };
  }
}

/** `INT_TO_REAL`, `TO_INT`, …: conversions between the five data types. */
const CONVERSION = /^(?:(BOOL|INT|DINT|REAL|TIME)_)?TO_(BOOL|INT|DINT|REAL|TIME)$/;
const isFunctionName = (up: string): boolean => Object.prototype.hasOwnProperty.call(FUNCTIONS, up) || CONVERSION.test(up);

interface FnInfo { min: number; max: number; time: boolean; usage: string; impl(args: TagValue[]): TagValue }
const nums = (a: TagValue[]): number[] => a as number[];
const FUNCTIONS: Record<string, FnInfo> = {
  ABS: { min: 1, max: 1, time: false, usage: 'ABS(x)', impl: (a) => Math.abs(nums(a)[0]) },
  MIN: { min: 2, max: 16, time: true, usage: 'MIN(a, b, …)', impl: (a) => Math.min(...nums(a)) },
  MAX: { min: 2, max: 16, time: true, usage: 'MAX(a, b, …)', impl: (a) => Math.max(...nums(a)) },
  LIMIT: { min: 3, max: 3, time: true, usage: 'LIMIT(下限, 值, 上限)', impl: (a) => Math.min(Math.max(nums(a)[1], nums(a)[0]), nums(a)[2]) },
  SEL: { min: 3, max: 3, time: true, usage: 'SEL(條件, FALSE 時的值, TRUE 時的值)', impl: (a) => (a[0] ? a[2] : a[1]) },
  TRUNC: { min: 1, max: 1, time: false, usage: 'TRUNC(x)', impl: (a) => Math.trunc(nums(a)[0]) },
};

// ---------------------------------------------------------------- program

class CompiledSt implements StProgram {
  private vars: TagValue[] = [];
  private fbs: FbSlot[] = [];
  private now = 0;

  constructor(readonly source: string, private readonly locals: Local[], private readonly body: Ex, private readonly maxIter: number) {
    this.reset();
  }

  reset(): void {
    this.vars = [];
    this.fbs = [];
    this.now = 0;
    for (const l of this.locals) {
      if (l.kind === 'var') this.vars[l.index] = l.initial;
      else {
        const inputs: Record<string, TagValue> = {};
        for (const [name, type] of Object.entries(FB_INFO[l.type].inputs)) inputs[name] = defaultTagValue(type);
        this.fbs[l.index] = { type: l.type, block: createFb(l.type), inputs, last: NaN };
      }
    }
  }

  run(ctx: { tags: TagTable; dtMs: number }): StRunResult {
    const dt = Number.isFinite(ctx.dtMs) && ctx.dtMs > 0 ? ctx.dtMs : 0;
    this.now += dt;
    const env: Env = { tags: ctx.tags, vars: this.vars, fbs: this.fbs, lines: new Set<number>(), iter: 0, maxIter: this.maxIter, now: this.now, dt };
    let fault: StFault | null = null;
    try {
      this.body(env);
    } catch (e) {
      if (e instanceof FaultSignal) fault = e.fault;
      else if (e instanceof UnknownTagError) fault = { code: 'unknown-tag', line: [...env.lines].pop() ?? 0, detail: e.message };
      else throw e;
    }
    return { lines: env.lines, fault };
  }

  variables(): StVariable[] {
    return this.locals.map((l) => {
      if (l.kind === 'var') return { name: l.name, type: l.type, value: this.vars[l.index] };
      const slot = this.fbs[l.index];
      const members: Record<string, TagValue> = { ...slot.inputs };
      for (const name of Object.keys(FB_INFO[l.type].outputs)) members[name] = (slot.block as unknown as Record<string, TagValue>)[name];
      return { name: l.name, type: l.type, members };
    });
  }

  getVar(name: string): TagValue | undefined {
    const [head, member] = name.toUpperCase().split('.');
    const l = this.locals.find((x) => x.name.toUpperCase() === head);
    if (!l) return undefined;
    if (l.kind === 'var') return member === undefined ? this.vars[l.index] : undefined;
    if (member === undefined) return undefined;
    const slot = this.fbs[l.index];
    if (member in FB_INFO[l.type].outputs) return (slot.block as unknown as Record<string, TagValue>)[member];
    return slot.inputs[member];
  }
}

/**
 * Compile Structured Text. Reports the first syntax error, or (when the syntax is fine) every
 * name and type error, each with line, column and a zh-TW message for the learner.
 */
export function compileST(source: string, opts: StCompileOptions = {}): StCompileResult {
  let tree: { decls: Decl[]; body: Stmt[] };
  const c = new Compiler(opts.tags);
  let body: Ex;
  try {
    tree = new Parser(lex(source)).parseProgram();
    c.declare(tree.decls);
    body = c.block(tree.body);
  } catch (e) {
    if (e instanceof StSyntaxError) return { ok: false, errors: [e.error] };
    if (e instanceof RangeError) return { ok: false, errors: [{ line: 1, col: 1, code: 'unsupported', message: '程式的巢狀層數太深（括號或區塊套了太多層），請簡化寫法。' }] };
    throw e;
  }
  if (c.errors.length) {
    const seen = new Set<string>();
    const errors = c.errors
      .filter((x) => { const key = `${x.line}:${x.col}:${x.code}`; if (seen.has(key)) return false; seen.add(key); return true; })
      .sort((a, b) => a.line - b.line || a.col - b.col);
    return { ok: false, errors };
  }
  const maxIter = Math.max(1, Math.floor(opts.maxLoopIterations ?? 10_000));
  return { ok: true, program: new CompiledSt(source, [...c.locals.values()], body, maxIter), warnings: c.warnings };
}

/** Learner-facing (zh-TW) sentence for a run-time fault of an ST program. */
export function describeStFault(fault: StFault): string {
  switch (fault.code) {
    case 'div-by-zero': return `第 ${fault.line} 行：除以零。請在做除法前先確認除數不是 0。`;
    case 'loop-limit': return `第 ${fault.line} 行：迴圈在一次掃描裡跑太多次（可能是無窮迴圈）。PLC 的每次掃描都必須很快結束，否則 watchdog 會讓 CPU 停機。`;
    default: return `第 ${fault.line} 行：程式用到的標籤不存在（${fault.detail}）。`;
  }
}
