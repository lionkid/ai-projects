import { describe, it, expect } from 'vitest';
import {
  validateTopicName, validateTopicFilter, topicMatches, explainTopicMatch, filterCovers, describeTopicIssue, describeTopicMatch,
  topicLevels, utf8Length,
} from './topic';

describe('validateTopicName', () => {
  it('accepts ordinary names, also with spaces, empty levels and a lone slash', () => {
    for (const t of ['plant/line1/filler/temperature', 'Accounts payable', '/', '/finance', 'a//b', '$SYS/broker/uptime', '溫度/一號線']) {
      expect(validateTopicName(t), t).toEqual({ ok: true });
    }
  });

  it('rejects empty names, wildcards and the null character', () => {
    expect(validateTopicName('').code).toBe('empty');
    expect(validateTopicName('plant/+/temp')).toMatchObject({ ok: false, code: 'wildcard-in-topic-name', level: 1 });
    expect(validateTopicName('plant/#')).toMatchObject({ ok: false, code: 'wildcard-in-topic-name', level: 1 });
    expect(validateTopicName('a\u0000b').code).toBe('null-character');
  });

  it('limits the length to 65535 UTF-8 bytes', () => {
    expect(validateTopicName('x'.repeat(65535)).ok).toBe(true);
    expect(validateTopicName('x'.repeat(65536)).code).toBe('too-long');
    // 21846 CJK characters × 3 bytes = 65538 bytes although the string is short in characters.
    expect(validateTopicName('溫'.repeat(21846)).code).toBe('too-long');
  });
});

describe('validateTopicFilter', () => {
  it('accepts the filters given as valid in MQTT 3.1.1 §4.7.1', () => {
    for (const f of ['#', '+', 'sport/#', 'sport/tennis/player1/#', '+/tennis/#', 'sport/+/player1', '/+', '+/+', '$SYS/#', 'sport/tennis/+']) {
      expect(validateTopicFilter(f), f).toEqual({ ok: true });
    }
  });

  it('rejects the filters given as invalid in MQTT 3.1.1 §4.7.1', () => {
    expect(validateTopicFilter('sport/tennis#')).toMatchObject({ ok: false, code: 'multi-level-not-alone', level: 1 });
    expect(validateTopicFilter('sport/tennis/#/ranking')).toMatchObject({ ok: false, code: 'multi-level-not-last', level: 2 });
    expect(validateTopicFilter('sport+')).toMatchObject({ ok: false, code: 'single-level-not-alone', level: 0 });
    expect(validateTopicFilter('#/a').code).toBe('multi-level-not-last');
    expect(validateTopicFilter('a/b+/c').code).toBe('single-level-not-alone');
    expect(validateTopicFilter('').code).toBe('empty');
  });

  it('explains each problem in zh-TW', () => {
    expect(describeTopicIssue(validateTopicFilter('sport/#'))).toBe('');
    expect(describeTopicIssue(validateTopicFilter('a/#/b'))).toContain('最後一層');
    expect(describeTopicIssue(validateTopicFilter('a/b#'))).toContain('單獨佔一層');
    expect(describeTopicIssue(validateTopicName('a/+'))).toContain('第 2 層');
    expect(describeTopicIssue(validateTopicName(''))).toContain('空字串');
  });
});

describe('topicMatches', () => {
  // [filter, topic, expected] — the cases of MQTT 3.1.1 §4.7.1–4.7.3 plus plant-floor examples.
  const table: [string, string, boolean][] = [
    // multi-level wildcard
    ['sport/tennis/player1/#', 'sport/tennis/player1', true],
    ['sport/tennis/player1/#', 'sport/tennis/player1/ranking', true],
    ['sport/tennis/player1/#', 'sport/tennis/player1/score/wimbledon', true],
    ['sport/#', 'sport', true],
    ['sport/#', 'sports', false],
    ['#', 'sport/tennis', true],
    ['#', '/', true],
    // single-level wildcard
    ['sport/tennis/+', 'sport/tennis/player1', true],
    ['sport/tennis/+', 'sport/tennis/player2', true],
    ['sport/tennis/+', 'sport/tennis/player1/ranking', false],
    ['sport/+', 'sport', false],
    ['sport/+', 'sport/', true],
    ['+', 'sport', true],
    ['+', 'sport/tennis', false],
    ['+/tennis/#', 'sport/tennis/player1', true],
    ['sport/+/player1', 'sport/tennis/player1', true],
    ['sport/+/player1', 'sport/tennis/player2', false],
    // empty levels and leading slashes are real levels
    ['+/+', '/finance', true],
    ['/+', '/finance', true],
    ['+', '/finance', false],
    ['a//b', 'a//b', true],
    ['a/+/b', 'a//b', true],
    ['a/b', 'a//b', false],
    ['a/b', 'a/b/', false],
    ['a/b/', 'a/b/', true],
    // case sensitive, exact
    ['plant/line1/temp', 'plant/line1/temp', true],
    ['plant/Line1/temp', 'plant/line1/temp', false],
    ['plant/line1', 'plant/line1/temp', false],
    ['plant/line1/temp', 'plant/line1', false],
    // topics beginning with $ are not matched by filters starting with a wildcard
    ['#', '$SYS/broker/clients/connected', false],
    ['+/broker/clients/connected', '$SYS/broker/clients/connected', false],
    ['+/monitor/Clients', '$SYS/monitor/Clients', false],
    ['$SYS/#', '$SYS/broker/clients/connected', true],
    ['$SYS/monitor/+', '$SYS/monitor/Clients', true],
    ['$SYS/#', '$SYS', true],
    // a '$' that is not the first character is nothing special
    ['#', 'plant/$internal', true],
    // invalid arguments never match
    ['sport/tennis#', 'sport/tennis', false],
    ['sport/#/x', 'sport/a/x', false],
    ['sport/+', 'sport/+', false],
    ['#', '', false],
  ];
  for (const [filter, topic, expected] of table) {
    it(`"${filter}" ${expected ? 'matches' : 'does not match'} "${topic}"`, () => {
      expect(topicMatches(filter, topic)).toBe(expected);
    });
  }
});

describe('explainTopicMatch', () => {
  it('traces a successful match level by level', () => {
    expect(explainTopicMatch('plant/+/filler/#', 'plant/line1/filler/temp/pv')).toEqual({
      matches: true,
      levels: [
        { filter: 'plant', topic: 'plant', result: 'equal' },
        { filter: '+', topic: 'line1', result: 'single' },
        { filter: 'filler', topic: 'filler', result: 'equal' },
        { filter: '#', topic: 'temp/pv', result: 'multi' },
      ],
    });
  });

  it('stops at the first level that fails and says why', () => {
    const tooShort = explainTopicMatch('sport/+', 'sport');
    expect(tooShort.matches).toBe(false);
    expect(tooShort.levels[1]).toEqual({ filter: '+', result: 'topic-too-short' });
    expect(describeTopicMatch(tooShort)).toContain('第 2 層');

    const tooLong = explainTopicMatch('sport/tennis', 'sport/tennis/player1');
    expect(tooLong.levels[2]).toEqual({ topic: 'player1', result: 'topic-too-long' });

    const diff = explainTopicMatch('plant/Line1', 'plant/line1');
    expect(diff.levels[1]).toEqual({ filter: 'Line1', topic: 'line1', result: 'different' });
    expect(describeTopicMatch(diff)).toContain('大小寫');
  });

  it('reports the $-topic rule and invalid input as whole-match reasons', () => {
    expect(explainTopicMatch('#', '$SYS/x')).toEqual({ matches: false, reason: 'dollar-topic', levels: [] });
    expect(describeTopicMatch(explainTopicMatch('#', '$SYS/x'))).toContain('$SYS/#');
    expect(explainTopicMatch('a/#/b', 'a/x/b').reason).toBe('invalid-filter');
    expect(explainTopicMatch('a/+', 'a/+').reason).toBe('invalid-topic');
    // "#" also covers the parent level itself: zero remaining levels.
    expect(explainTopicMatch('sport/#', 'sport').levels[1]).toEqual({ filter: '#', topic: undefined, result: 'multi' });
    expect(describeTopicMatch(explainTopicMatch('sport/#', 'sport'))).toContain('上一層本身');
  });
});

describe('filterCovers', () => {
  it('tells whether every topic of the inner filter is matched by the outer one', () => {
    expect(filterCovers('plant/#', 'plant/+/temp')).toBe(true);
    expect(filterCovers('plant/#', 'plant')).toBe(true);
    expect(filterCovers('plant/+/temp', 'plant/line1/temp')).toBe(true);
    expect(filterCovers('plant/+/temp', 'plant/#')).toBe(false);
    expect(filterCovers('plant/line1/temp', 'plant/+/temp')).toBe(false);
    expect(filterCovers('plant/+', 'plant')).toBe(false);
    expect(filterCovers('a/+/#', 'a/#')).toBe(false);
    expect(filterCovers('#', 'anything/at/all')).toBe(true);
    expect(filterCovers('#', '$SYS/#')).toBe(false);
    expect(filterCovers('$SYS/#', '$SYS/broker/+')).toBe(true);
  });
});

describe('helpers', () => {
  it('splits levels and counts UTF-8 bytes', () => {
    expect(topicLevels('/a//b')).toEqual(['', 'a', '', 'b']);
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('溫度')).toBe(6);
    expect(utf8Length('😀')).toBe(4);
  });
});
