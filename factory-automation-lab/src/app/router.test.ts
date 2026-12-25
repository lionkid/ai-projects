import { describe, it, expect } from 'vitest';
import { parseRoute, lessonHref, glossaryHref } from './router';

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
});
