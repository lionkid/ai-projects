/**
 * Minimal hash router.
 *
 * Every view has a plain address made of letters, digits and hyphens only (`#lesson-<id>`, `#glossary`,
 * `#reference`, `#dev-<demo>`, `#home`), because pages that embed the app relay only that kind of hash to
 * the address bar. The older path form (`#/lesson/<id>`, `#/glossary`, ...) is still accepted everywhere and
 * is rewritten to the plain form on arrival.
 */
export type Route =
  | { name: 'home' }
  | { name: 'lesson'; id: string }
  | { name: 'chapter'; chapter: number }
  | { name: 'glossary'; term?: string }
  | { name: 'reference' }
  | { name: 'dev'; demo?: string }
  | { name: 'notfound'; path: string };

export function parseRoute(hash: string = location.hash): Route {
  const path = hash.replace(/^#/, '') || '/';
  if (path === '/' || path === '' || path === 'home') return { name: 'home' };
  let m = /^(?:\/lesson\/|lesson-)([\w-]+)\/?$/.exec(path);
  if (m) return { name: 'lesson', id: m[1] };
  m = /^(?:\/chapter\/|chapter-)(\d+)\/?$/.exec(path);
  if (m) return { name: 'chapter', chapter: Number(m[1]) };
  m = /^\/glossary(?:\/([^/]+))?\/?$/.exec(path);
  if (m) return { name: 'glossary', term: m[1] ? safeDecode(m[1]) : undefined };
  if (path === 'glossary') return { name: 'glossary', term: undefined };
  if (/^(?:\/reference\/?|reference)$/.test(path)) return { name: 'reference' };
  m = /^\/dev(?:\/([\w-]+))?\/?$/.exec(path) ?? /^dev(?:-([\w-]+))?$/.exec(path);
  if (m) return { name: 'dev', demo: m[1] };
  return { name: 'notfound', path };
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** The plain `#name` address of a route, or null when it has none (a glossary term, an unknown path). */
export function plainHash(route: Route): string | null {
  switch (route.name) {
    case 'home': return '#home';
    case 'lesson': return `#lesson-${route.id}`;
    case 'chapter': return `#chapter-${route.chapter}`;
    case 'glossary': return route.term === undefined ? '#glossary' : null;
    case 'reference': return '#reference';
    case 'dev': return route.demo ? `#dev-${route.demo}` : '#dev';
    default: return null;
  }
}

export function lessonHref(id: string): string { return `#lesson-${id}`; }
export function chapterHref(n: number): string { return `#chapter-${n}`; }
export function glossaryHref(term?: string): string { return term ? `#/glossary/${encodeURIComponent(term)}` : '#glossary'; }

export function onRoute(cb: (r: Route) => void): () => void {
  const handler = () => {
    const route = parseRoute();
    // Arrived through a path-form link: switch the address to the plain form first. The replacement
    // fires its own hashchange, which then renders the view exactly once.
    const plain = plainHash(route);
    if (plain && location.hash && location.hash !== plain) {
      try { location.replace(plain); return; } catch { /* keep the address as it is and render */ }
    }
    cb(route);
  };
  window.addEventListener('hashchange', handler);
  handler();
  return () => window.removeEventListener('hashchange', handler);
}

export function navigate(hash: string): void {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}
