import { useEffect, useState } from 'preact/hooks';

export type Route =
  | { name: 'dashboard' }
  | { name: 'skill'; skillId: string; actionId?: string }
  | { name: 'item'; itemId: string }
  | { name: 'bank'; itemId?: string }
  | { name: 'import' }
  | { name: 'compare'; profileId?: string }
  | { name: 'snapshot'; payload: string }
  | { name: 'profiles' }
  | { name: 'impressum' }
  | { name: 'privacy' }
  | { name: 'notfound'; path: string };

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, '') || '/';
  let parts: string[];
  try {
    parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return { name: 'notfound', path };
  }
  if (parts.length === 0) return { name: 'dashboard' };
  if (parts[0] === 'skill' && parts[1]) return parts[2] ? { name: 'skill', skillId: parts[1], actionId: parts[2] } : { name: 'skill', skillId: parts[1] };
  if (parts[0] === 'item' && parts[1]) return { name: 'item', itemId: parts[1] };
  if (parts[0] === 'bank') return parts[1] ? { name: 'bank', itemId: parts[1] } : { name: 'bank' };
  if (parts[0] === 'compare') return parts[1] ? { name: 'compare', profileId: parts[1] } : { name: 'compare' };
  if (parts[0] === 'snap' && parts[1]) return { name: 'snapshot', payload: parts.slice(1).join('/') };
  if (parts[0] === 'import') return { name: 'import' };
  if (parts[0] === 'profiles') return { name: 'profiles' };
  if (parts[0] === 'impressum') return { name: 'impressum' };
  if (parts[0] === 'datenschutz' || parts[0] === 'privacy') return { name: 'privacy' };
  return { name: 'notfound', path };
}

export const hrefFor = {
  dashboard: () => '#/',
  /** With actionId: opens the XP tab with that row selected and its detail open. */
  skill: (id: string, actionId?: string) =>
    `#/skill/${encodeURIComponent(id)}${actionId ? `/${encodeURIComponent(actionId)}` : ''}`,
  item: (id: string) => `#/item/${encodeURIComponent(id)}`,
  bank: (itemId?: string) => (itemId ? `#/bank/${encodeURIComponent(itemId)}` : '#/bank'),
  compare: (profileId?: string) => (profileId ? `#/compare/${encodeURIComponent(profileId)}` : '#/compare'),
  /** payload must be URL-safe (base64url). */
  snapshot: (payload: string) => `#/snap/${payload}`,
  import: () => '#/import',
  profiles: () => '#/profiles',
  impressum: () => '#/impressum',
  privacy: () => '#/datenschutz',
};

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
}
