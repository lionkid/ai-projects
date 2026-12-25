/**
 * MQTT topic names and topic filters (MQTT 3.1.1 §4.7; the rules are unchanged in MQTT 5 except
 * for shared subscriptions, see README).
 *
 * - A *topic name* is what a PUBLISH carries: no wildcards.
 * - A *topic filter* is what a SUBSCRIBE carries: may contain `+` (exactly one level) and `#`
 *   (the rest, including the parent level; must be the last level).
 */

/** Topic names and filters are UTF-8 strings of at most 65 535 bytes [MQTT-4.7.3-3]. */
export const TOPIC_MAX_BYTES = 65535;

export type TopicIssueCode =
  /** Zero-length string [MQTT-4.7.3-1]. */
  | 'empty'
  /** More than 65 535 UTF-8 bytes [MQTT-4.7.3-3]. */
  | 'too-long'
  /** Contains U+0000 [MQTT-4.7.3-2]. */
  | 'null-character'
  /** `+` or `#` in a topic name used for PUBLISH [MQTT-4.7.1-1]. */
  | 'wildcard-in-topic-name'
  /** `#` is not the last level of the filter, e.g. `sport/#/ranking` [MQTT-4.7.1-2]. */
  | 'multi-level-not-last'
  /** `#` shares its level with other characters, e.g. `sport/tennis#` [MQTT-4.7.1-2]. */
  | 'multi-level-not-alone'
  /** `+` shares its level with other characters, e.g. `sport+` [MQTT-4.7.1-3]. */
  | 'single-level-not-alone';

export interface TopicCheck {
  ok: boolean;
  code?: TopicIssueCode;
  /** 0-based index of the offending level, when the problem belongs to one level. */
  level?: number;
  /** English explanation. Use `describeTopicIssue()` for learner-facing zh-TW text. */
  detail?: string;
}

const OK: TopicCheck = { ok: true };

/** Number of bytes of `text` in UTF-8 (MQTT strings are UTF-8 on the wire). */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) { n += 4; i++; } // surrogate pair
    else n += 3;
  }
  return n;
}

/** Split a topic into its levels: `'a//b'` → `['a', '', 'b']`, `'/a'` → `['', 'a']`. */
export function topicLevels(topic: string): string[] {
  return topic.split('/');
}

function common(text: string): TopicCheck | null {
  if (text.length === 0) return { ok: false, code: 'empty', detail: 'A topic must be at least one character long.' };
  if (text.includes('\u0000')) return { ok: false, code: 'null-character', detail: 'A topic must not contain the null character U+0000.' };
  if (utf8Length(text) > TOPIC_MAX_BYTES) return { ok: false, code: 'too-long', detail: 'A topic must not be longer than 65535 UTF-8 bytes.' };
  return null;
}

/** Check a topic name (the topic of a PUBLISH or of a will message). */
export function validateTopicName(topic: string): TopicCheck {
  const c = common(topic);
  if (c) return c;
  const levels = topicLevels(topic);
  for (let i = 0; i < levels.length; i++) {
    if (levels[i].includes('+') || levels[i].includes('#')) {
      return { ok: false, code: 'wildcard-in-topic-name', level: i, detail: `Level ${i + 1} ("${levels[i]}") contains a wildcard; wildcards are only allowed in subscriptions.` };
    }
  }
  return OK;
}

/** Check a topic filter (the topic of a SUBSCRIBE / UNSUBSCRIBE). */
export function validateTopicFilter(filter: string): TopicCheck {
  const c = common(filter);
  if (c) return c;
  const levels = topicLevels(filter);
  for (let i = 0; i < levels.length; i++) {
    const l = levels[i];
    if (l.includes('#')) {
      if (l !== '#') return { ok: false, code: 'multi-level-not-alone', level: i, detail: `"#" must occupy a whole level; "${l}" mixes it with other characters.` };
      if (i !== levels.length - 1) return { ok: false, code: 'multi-level-not-last', level: i, detail: '"#" must be the last level of the filter.' };
    }
    if (l.includes('+') && l !== '+') return { ok: false, code: 'single-level-not-alone', level: i, detail: `"+" must occupy a whole level; "${l}" mixes it with other characters.` };
  }
  return OK;
}

/**
 * Does `topic` (a topic name) match `filter` (a topic filter)?
 *
 * Follows MQTT 3.1.1 §4.7: `+` matches exactly one level (also an empty one), `#` matches any
 * number of remaining levels including zero (so `a/#` matches `a`), matching is case sensitive,
 * and a filter that starts with a wildcard never matches a topic starting with `$`
 * [MQTT-4.7.2-1]. Returns false when either argument is invalid.
 */
export function topicMatches(filter: string, topic: string): boolean {
  return explainTopicMatch(filter, topic).matches;
}

export type LevelMatch =
  /** Literal level equal in filter and topic. */
  | 'equal'
  /** `+` consumed this topic level. */
  | 'single'
  /** `#` consumed this and all following topic levels (possibly none). */
  | 'multi'
  /** Literal levels differ. */
  | 'different'
  /** The filter has a level but the topic has ended. */
  | 'topic-too-short'
  /** The topic has more levels than the filter (and the filter does not end in `#`). */
  | 'topic-too-long';

export interface TopicMatchExplanation {
  matches: boolean;
  /**
   * Why the match failed as a whole, when it is not a level-by-level mismatch:
   * `'invalid-filter'`, `'invalid-topic'`, or `'dollar-topic'` (wildcard filter vs. `$…` topic).
   */
  reason?: 'invalid-filter' | 'invalid-topic' | 'dollar-topic';
  /** One entry per compared level, in order, up to and including the first failure. */
  levels: { filter?: string; topic?: string; result: LevelMatch }[];
}

/** `topicMatches` with the level-by-level trace, for lessons that visualise wildcard matching. */
export function explainTopicMatch(filter: string, topic: string): TopicMatchExplanation {
  if (!validateTopicFilter(filter).ok) return { matches: false, reason: 'invalid-filter', levels: [] };
  if (!validateTopicName(topic).ok) return { matches: false, reason: 'invalid-topic', levels: [] };
  const f = topicLevels(filter);
  const t = topicLevels(topic);
  if (topic.startsWith('$') && (f[0] === '#' || f[0] === '+')) return { matches: false, reason: 'dollar-topic', levels: [] };
  const levels: TopicMatchExplanation['levels'] = [];
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') {
      levels.push({ filter: '#', topic: i < t.length ? t.slice(i).join('/') : undefined, result: 'multi' });
      return { matches: true, levels };
    }
    if (i >= t.length) {
      levels.push({ filter: f[i], result: 'topic-too-short' });
      return { matches: false, levels };
    }
    if (f[i] === '+') { levels.push({ filter: '+', topic: t[i], result: 'single' }); continue; }
    if (f[i] !== t[i]) {
      levels.push({ filter: f[i], topic: t[i], result: 'different' });
      return { matches: false, levels };
    }
    levels.push({ filter: f[i], topic: t[i], result: 'equal' });
  }
  if (t.length > f.length) {
    levels.push({ topic: t.slice(f.length).join('/'), result: 'topic-too-long' });
    return { matches: false, levels };
  }
  return { matches: true, levels };
}

/**
 * Does the filter `outer` cover the filter `inner`, i.e. does every topic matched by `inner` also
 * match `outer`? Used for access-control checks on SUBSCRIBE: `plant/#` covers `plant/+/temp`,
 * `plant/+/temp` does not cover `plant/#`.
 */
export function filterCovers(outer: string, inner: string): boolean {
  if (!validateTopicFilter(outer).ok || !validateTopicFilter(inner).ok) return false;
  const o = topicLevels(outer);
  const n = topicLevels(inner);
  // A wildcard at the first level never matches `$…` topics, so it cannot cover a `$…` filter.
  if (inner.startsWith('$') && (o[0] === '#' || o[0] === '+')) return false;
  for (let i = 0; i < o.length; i++) {
    if (o[i] === '#') return true;
    if (i >= n.length) return false;
    if (n[i] === '#') return false; // inner matches arbitrarily deep topics, outer does not
    if (o[i] === '+') continue; // covers a literal level and '+'
    if (o[i] !== n[i]) return false; // also rejects inner '+' against an outer literal
  }
  return n.length === o.length;
}

/** Learner-facing (zh-TW) explanation of a failed topic check. Returns '' when the check passed. */
export function describeTopicIssue(check: TopicCheck): string {
  const lv = check.level != null ? `第 ${check.level + 1} 層` : '';
  switch (check.code) {
    case undefined: return '';
    case 'empty': return 'Topic 不能是空字串，至少要有一個字元。';
    case 'too-long': return 'Topic 太長：UTF-8 編碼後不可超過 65535 bytes。';
    case 'null-character': return 'Topic 不可包含 null 字元（U+0000）。';
    case 'wildcard-in-topic-name': return `${lv}含有萬用字元：發佈（PUBLISH）用的 topic 不能有 + 或 #，萬用字元只能用在訂閱。`;
    case 'multi-level-not-last': return `${lv}的 # 不在最後：多層萬用字元 # 只能放在 topic filter 的最後一層。`;
    case 'multi-level-not-alone': return `${lv}的 # 必須單獨佔一層（例如 line1/#），不能寫成 line1#。`;
    case 'single-level-not-alone': return `${lv}的 + 必須單獨佔一層（例如 line1/+/temp），不能寫成 line+。`;
  }
}

/** Learner-facing (zh-TW) one-line explanation of why a filter does or does not match a topic. */
export function describeTopicMatch(x: TopicMatchExplanation): string {
  if (x.reason === 'invalid-filter') return '訂閱用的 topic filter 本身不合法。';
  if (x.reason === 'invalid-topic') return '這不是合法的發佈 topic（不可為空、不可含萬用字元）。';
  if (x.reason === 'dollar-topic') return '以 $ 開頭的 topic（例如 $SYS/…）不會被開頭是萬用字元的 filter（# 或 +/…）比對到，必須明確訂閱 $SYS/#。';
  const last = x.levels[x.levels.length - 1];
  if (x.matches) {
    if (last?.result === 'multi') return last.topic === undefined ? '符合：# 也包含上一層本身（零個後續層級）。' : `符合：# 吃下剩餘的層級「${last.topic}」。`;
    return '符合：每一層都相同，或由 + 對應一層。';
  }
  const n = x.levels.length;
  switch (last?.result) {
    case 'different': return `不符合：第 ${n} 層 filter 是「${last.filter}」，topic 是「${last.topic}」（大小寫也要相同）。`;
    case 'topic-too-short': return `不符合：filter 還有第 ${n} 層「${last.filter}」，但 topic 已經結束（+ 一定要對應一層）。`;
    case 'topic-too-long': return `不符合：topic 多出「${last.topic}」，filter 沒有 # 可以吃下剩餘層級。`;
    default: return '不符合。';
  }
}
