/**
 * Structural editing of ladder programs. Every helper returns a new program and never mutates
 * its argument (untouched rungs and elements are shared), so programs can be kept in undo
 * stacks and compared by identity. An id that does not exist leaves the program unchanged.
 */
import { getElement, parseElementId } from './ladder';
import type { LadderProgram, LdContact, LdInput, LdOutput, Rung } from './ladder';

/** An empty contact slot (`?`): never conducts until a tag is chosen. */
export function emptyContact(): LdContact {
  return { t: 'contact', tag: '', mode: 'NO', slot: true };
}

/** A new rung `? => ?` with an empty contact and an empty coil. */
export function emptyRung(): Rung {
  return { in: emptyContact(), out: [{ t: 'coil', tag: '', mode: 'normal', slot: true }] };
}

/**
 * Canonical form of an input tree: nested series/parallel groups of the same kind are flattened,
 * groups with one child are replaced by the child, wires that sit in series with something else
 * are dropped, an empty series becomes a wire. Leaf objects keep their identity.
 */
export function normalizeInput(el: LdInput): LdInput {
  if (el.t === 'series') {
    const items: LdInput[] = [];
    for (const raw of el.items) {
      const item = normalizeInput(raw);
      if (item.t === 'series') items.push(...item.items);
      else if (item.t !== 'wire') items.push(item);
    }
    if (items.length === 0) return { t: 'wire' };
    if (items.length === 1) return items[0];
    return sameList(items, el.items) ? el : { t: 'series', items };
  }
  if (el.t === 'parallel') {
    const branches: LdInput[] = [];
    for (const raw of el.branches) {
      const branch = normalizeInput(raw);
      if (branch.t === 'parallel') branches.push(...branch.branches);
      else branches.push(branch);
    }
    if (branches.length === 1) return branches[0];
    return sameList(branches, el.branches) ? el : { t: 'parallel', branches };
  }
  return el;
}

function sameList(a: readonly LdInput[], b: readonly LdInput[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** {@link normalizeInput} applied to every rung. */
export function normalizeLadder(program: LadderProgram): LadderProgram {
  let changed = false;
  const rungs = program.rungs.map((r) => {
    const input = normalizeInput(r.in);
    if (input === r.in) return r;
    changed = true;
    return { ...r, in: input };
  });
  return changed ? { rungs } : program;
}

function withRung(program: LadderProgram, index: number, fn: (rung: Rung) => Rung): LadderProgram {
  const rung = program.rungs[index];
  if (!rung) return program;
  const next = fn(rung);
  if (next === rung) return program;
  const rungs = program.rungs.slice();
  rungs[index] = next;
  return { rungs };
}

function children(el: LdInput): LdInput[] | null {
  return el.t === 'series' ? el.items : el.t === 'parallel' ? el.branches : null;
}

function withChildren(el: LdInput, list: LdInput[]): LdInput {
  return el.t === 'series' ? { t: 'series', items: list } : { t: 'parallel', branches: list };
}

/**
 * Rebuild the tree with the node at `path` replaced by `fn(node, parent)`; `fn` may return
 * several nodes (spliced into the parent) or none (removed). Returns null when the root is removed.
 */
function updateAt(el: LdInput, path: readonly number[], fn: (node: LdInput, parent: LdInput | null) => LdInput[], parent: LdInput | null = null): LdInput | null {
  if (path.length === 0) {
    const out = fn(el, parent);
    if (out.length === 0) return null;
    if (out.length === 1) return out[0];
    return { t: 'series', items: out };
  }
  const list = children(el);
  const [k, ...rest] = path;
  if (!list || !list[k]) return el;
  let replacement: LdInput[];
  if (rest.length === 0) replacement = fn(list[k], el);
  else {
    const sub = updateAt(list[k], rest, fn, el);
    replacement = sub ? [sub] : [];
  }
  const next = list.slice();
  next.splice(k, 1, ...replacement);
  return withChildren(el, next);
}

function editInput(program: LadderProgram, id: string, fn: (node: LdInput, parent: LdInput | null) => LdInput[]): LadderProgram {
  const ref = parseElementId(id);
  if (!ref || ref.side !== 'in' || getElement(program, id) === undefined) return program;
  return withRung(program, ref.rung, (rung) => {
    const next = updateAt(rung.in, ref.path, fn);
    return { ...rung, in: next ? normalizeInput(next) : emptyContact() };
  });
}

/** Replace the element with the given id (an input by an input, an output by an output). */
export function replaceElement(program: LadderProgram, id: string, element: LdInput | LdOutput): LadderProgram {
  const ref = parseElementId(id);
  if (!ref || getElement(program, id) === undefined) return program;
  if (ref.side === 'out') {
    return withRung(program, ref.rung, (rung) => {
      const out = rung.out.slice();
      out[ref.path[0]] = element as LdOutput;
      return { ...rung, out };
    });
  }
  return editInput(program, id, () => [element as LdInput]);
}

/**
 * Remove an element. Groups left with one child collapse; removing the last input of a rung
 * leaves an empty contact slot (a rung never loses its condition by accident); the only output
 * of a rung cannot be removed.
 */
export function deleteElement(program: LadderProgram, id: string): LadderProgram {
  const ref = parseElementId(id);
  if (!ref || getElement(program, id) === undefined) return program;
  if (ref.side === 'out') {
    return withRung(program, ref.rung, (rung) => (rung.out.length <= 1 ? rung : { ...rung, out: rung.out.filter((_, k) => k !== ref.path[0]) }));
  }
  return editInput(program, id, () => []);
}

/** Put `element` in series (AND) with the element `id`, to its right (default) or left. */
export function insertSeries(program: LadderProgram, id: string, element: LdInput, side: 'before' | 'after' = 'after'): LadderProgram {
  // Inside a series the result is spliced in place; anywhere else it becomes a new series group.
  return editInput(program, id, (node, parent) => {
    const pair = side === 'after' ? [node, element] : [element, node];
    return parent?.t === 'series' ? pair : [{ t: 'series', items: pair }];
  });
}

/** Add `element` as a parallel branch (OR) next to the element `id`, below it. */
export function insertParallel(program: LadderProgram, id: string, element: LdInput): LadderProgram {
  // normalizeInput merges the new two-branch group into an enclosing parallel group.
  return editInput(program, id, (node) => [{ t: 'parallel', branches: node.t === 'parallel' ? [...node.branches, element] : [node, element] }]);
}

/** Add an output to a rung (at the end, or at position `index`). */
export function addOutput(program: LadderProgram, rung: number, output: LdOutput, index?: number): LadderProgram {
  return withRung(program, rung, (r) => {
    const out = r.out.slice();
    out.splice(index ?? out.length, 0, output);
    return { ...r, out };
  });
}

/** Insert a rung (default: `? => ?`) at `index` (default: at the end). */
export function addRung(program: LadderProgram, rung: Rung = emptyRung(), index?: number): LadderProgram {
  const rungs = program.rungs.slice();
  const at = Math.max(0, Math.min(rungs.length, index ?? rungs.length));
  rungs.splice(at, 0, rung);
  return { rungs };
}

export function removeRung(program: LadderProgram, index: number): LadderProgram {
  if (!program.rungs[index]) return program;
  return { rungs: program.rungs.filter((_, i) => i !== index) };
}

/** Move a rung to a new position; rung order is execution order. */
export function moveRung(program: LadderProgram, from: number, to: number): LadderProgram {
  if (!program.rungs[from] || to < 0 || to >= program.rungs.length || from === to) return program;
  const rungs = program.rungs.slice();
  const [rung] = rungs.splice(from, 1);
  rungs.splice(to, 0, rung);
  return { rungs };
}

export function setRungComment(program: LadderProgram, index: number, comment: string | undefined): LadderProgram {
  return withRung(program, index, (r) => {
    const next: Rung = { ...r };
    if (comment) next.comment = comment; else delete next.comment;
    return next;
  });
}
