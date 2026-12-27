/**
 * Unified Namespace (UNS) topic naming: one broker, one tree, organised by the ISA-95 equipment
 * hierarchy so that anyone can find a value by where it physically is:
 *
 *   <enterprise>/<site>/<area>/<line>/<cell>/…           acme/taipei/bottling/line1/filler/speed
 *
 * UNS is a convention, not a standard. The checks below are common best practice (lower case,
 * no spaces, no skipped levels); a plant may choose other rules as long as it is consistent.
 */
import { validateTopicName } from './topic';

/** The ISA-95 equipment hierarchy levels used as the first topic levels. */
export const UNS_LEVELS = ['enterprise', 'site', 'area', 'line', 'cell'] as const;
export type UnsLevel = (typeof UNS_LEVELS)[number];

export interface UnsPath {
  enterprise: string;
  site: string;
  area: string;
  line: string;
  cell?: string;
  /** Levels below the hierarchy: the tag or message name, possibly grouped, e.g. `['speed']` or `['state', 'alarm']`. */
  tag?: string[];
}

/** `{ enterprise: 'acme', site: 'taipei', area: 'bottling', line: 'line1', cell: 'filler', tag: ['speed'] }` → `acme/taipei/bottling/line1/filler/speed`. */
export function buildUnsTopic(path: UnsPath): string {
  const parts = [path.enterprise, path.site, path.area, path.line];
  if (path.cell !== undefined) parts.push(path.cell);
  return [...parts, ...(path.tag ?? [])].join('/');
}

/** Split a topic into hierarchy levels; null when it has fewer than four levels. Levels after the fifth are the tag. */
export function parseUnsTopic(topic: string): UnsPath | null {
  const parts = topic.split('/');
  if (parts.length < 4) return null;
  const [enterprise, site, area, line, cell, ...tag] = parts;
  const path: UnsPath = { enterprise, site, area, line };
  if (cell !== undefined) path.cell = cell;
  if (tag.length) path.tag = tag;
  return path;
}

export type UnsIssueCode = 'invalid-topic' | 'leading-slash' | 'trailing-slash' | 'empty-level' | 'system-topic' | 'space' | 'uppercase' | 'special-character' | 'too-shallow' | 'too-deep';

export interface UnsIssue {
  code: UnsIssueCode;
  /** `error`: breaks MQTT or the hierarchy. `warning`: works, but against the naming convention. */
  severity: 'error' | 'warning';
  /** 0-based index of the offending level, where applicable. */
  level?: number;
  detail: string;
}

export interface UnsRules {
  /** Fewest levels a data topic may have. Default 5: four hierarchy levels and a name. */
  minLevels?: number;
  /** Default 8. */
  maxLevels?: number;
}

/** Check a publish topic against the naming convention. An empty result means it is fine. */
export function validateUnsTopic(topic: string, rules: UnsRules = {}): UnsIssue[] {
  const issues: UnsIssue[] = [];
  const check = validateTopicName(topic);
  if (!check.ok) {
    issues.push({ code: 'invalid-topic', severity: 'error', level: check.level, detail: `Not a valid MQTT topic name: ${check.detail ?? check.code}.` });
    return issues;
  }
  const levels = topic.split('/');
  if (topic.startsWith('$')) issues.push({ code: 'system-topic', severity: 'error', level: 0, detail: 'Topics that start with $ are reserved for the broker ($SYS) and are not matched by # or +.' });
  if (topic.startsWith('/')) issues.push({ code: 'leading-slash', severity: 'error', level: 0, detail: 'A leading slash creates an empty first level.' });
  if (topic.endsWith('/') && topic.length > 1) issues.push({ code: 'trailing-slash', severity: 'error', level: levels.length - 1, detail: 'A trailing slash creates an empty last level.' });
  levels.forEach((name, level) => {
    if (name === '') {
      if (level !== 0 && level !== levels.length - 1) issues.push({ code: 'empty-level', severity: 'error', level, detail: 'Two slashes in a row: a hierarchy level was skipped.' });
      return;
    }
    if (/\s/.test(name)) issues.push({ code: 'space', severity: 'warning', level, detail: `"${name}" contains a space.` });
    if (/[A-Z]/.test(name)) issues.push({ code: 'uppercase', severity: 'warning', level, detail: `"${name}" has upper-case letters; topics are case-sensitive, so "Line1" and "line1" are different topics.` });
    if (/[^A-Za-z0-9_\-\s]/.test(name)) issues.push({ code: 'special-character', severity: 'warning', level, detail: `"${name}" has characters other than a–z, 0–9, "-" and "_".` });
  });
  const min = rules.minLevels ?? 5;
  const max = rules.maxLevels ?? 8;
  if (levels.length < min) issues.push({ code: 'too-shallow', severity: 'warning', detail: `${levels.length} level(s); the hierarchy enterprise/site/area/line plus a name needs at least ${min}.` });
  if (levels.length > max) issues.push({ code: 'too-deep', severity: 'warning', detail: `${levels.length} levels; more than ${max} is hard to browse and to filter.` });
  return issues;
}

/** Learner-facing (zh-TW) explanation of a naming issue. */
export function describeUnsIssue(issue: UnsIssue): string {
  switch (issue.code) {
    case 'invalid-topic': return '這不是合法的 MQTT topic：發布用的 topic 不能是空的，也不能含 + 或 #。';
    case 'leading-slash': return '開頭多了一個 /：會產生一個空白的第一層，訂閱 acme/# 的人收不到。';
    case 'trailing-slash': return '結尾多了一個 /：會產生一個空白的最後一層，和沒有斜線的 topic 是不同的 topic。';
    case 'empty-level': return '連續兩個 /：中間有一層是空的，代表階層被跳過了。';
    case 'system-topic': return '以 $ 開頭的 topic 保留給 Broker 自己使用（例如 $SYS），而且不會被 # 或 + 開頭的訂閱比對到。';
    case 'space': return '名稱裡有空白，容易在設定檔與指令列出錯；請改用 - 或 _。';
    case 'uppercase': return '名稱有大寫字母。Topic 會區分大小寫，Line1 與 line1 是兩個不同的 topic；統一用小寫最不容易出錯。';
    case 'special-character': return '名稱裡有特殊字元或非英數字元；建議只用小寫英文字母、數字、- 與 _。';
    case 'too-shallow': return '階層太少：看不出這筆資料屬於哪個廠、哪個區、哪條線。建議依 企業/廠區/區域/產線/設備/名稱 排列。';
    case 'too-deep': return '階層太深，不容易瀏覽，也很難用萬用字元訂閱。';
  }
}
