import { describe, it, expect } from 'vitest';
import { parseRoute, plainHash, lessonHref, chapterHref, glossaryHref, type Route } from './router';

describe('parseRoute', () => {
  it('parses home, lesson and chapter routes', () => {
    expect(parseRoute('')).toEqual({ name: 'home' });
    expect(parseRoute('#/')).toEqual({ name: 'home' });
    expect(parseRoute('#/lesson/ch04-03-modbus-rtu')).toEqual({ name: 'lesson', id: 'ch04-03-modbus-rtu' });
    expect(parseRoute('#/chapter/5')).toEqual({ name: 'chapter', chapter: 5 });
    expect(parseRoute('#/nope').name).toBe('notfound');
  });
  it('parses glossary, reference and dev routes', () => {
    expect(parseRoute('#/glossary')).toEqual({ name: 'glossary', term: undefined });
    expect(parseRoute(glossaryHref('RS-485'))).toEqual({ name: 'glossary', term: 'RS-485' });
    expect(parseRoute('#/reference')).toEqual({ name: 'reference' });
    expect(parseRoute('#/dev')).toEqual({ name: 'dev', demo: undefined });
    expect(parseRoute('#/dev/wiring-bench')).toEqual({ name: 'dev', demo: 'wiring-bench' });
  });
  it('round-trips lesson hrefs', () => {
    expect(parseRoute(lessonHref('ch00-01-how-to-use'))).toEqual({ name: 'lesson', id: 'ch00-01-how-to-use' });
  });
  it('parses the plain forms', () => {
    expect(parseRoute('#home')).toEqual({ name: 'home' });
    expect(parseRoute('#lesson-ch04-03-modbus-rtu')).toEqual({ name: 'lesson', id: 'ch04-03-modbus-rtu' });
    expect(parseRoute('#chapter-5')).toEqual({ name: 'chapter', chapter: 5 });
    expect(parseRoute('#glossary')).toEqual({ name: 'glossary', term: undefined });
    expect(parseRoute('#reference')).toEqual({ name: 'reference' });
    expect(parseRoute('#dev')).toEqual({ name: 'dev', demo: undefined });
    expect(parseRoute('#dev-wiring-bench')).toEqual({ name: 'dev', demo: 'wiring-bench' });
    expect(parseRoute('#nope').name).toBe('notfound');
    expect(parseRoute(chapterHref(3))).toEqual({ name: 'chapter', chapter: 3 });
  });
  it('gives every route except a glossary term a plain address that parses back to itself', () => {
    const routes: Route[] = [
      { name: 'home' }, { name: 'lesson', id: 'ch00-01-how-to-use' }, { name: 'chapter', chapter: 7 },
      { name: 'glossary', term: undefined }, { name: 'reference' }, { name: 'dev', demo: undefined }, { name: 'dev', demo: 'ladder' },
    ];
    for (const r of routes) {
      const plain = plainHash(r)!;
      expect(plain).toMatch(/^#[a-z0-9-]+$/);
      expect(parseRoute(plain)).toEqual(r);
      expect(plainHash(parseRoute(plain))).toBe(plain);
    }
    expect(plainHash({ name: 'glossary', term: 'RS-485' })).toBeNull();
    expect(plainHash({ name: 'notfound', path: '/x' })).toBeNull();
  });
  it('maps path-form addresses to the same plain address', () => {
    expect(plainHash(parseRoute('#/lesson/ch01-01-automation-pyramid/'))).toBe('#lesson-ch01-01-automation-pyramid');
    expect(plainHash(parseRoute('#/'))).toBe('#home');
    expect(plainHash(parseRoute('#/dev/net-diagram'))).toBe('#dev-net-diagram');
  });
  it('does not throw on a malformed glossary term', () => {
    expect(parseRoute('#/glossary/%E0%A4%A').name).toBe('glossary');
  });
});
