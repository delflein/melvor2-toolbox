/**
 * Game icon lookup. public/icons/manifest.json maps game resource paths ("res://...png") to files under
 * public/icons/. The manifest is fetched once; until then (or if it is missing) iconUrl returns undefined and
 * callers show a placeholder. Use useIconsReady() in a component to re-render when the manifest arrives.
 */
import { useEffect, useState } from 'preact/hooks';

let manifest: Record<string, string> | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const base = () => import.meta.env.BASE_URL;

export function loadIcons(): Promise<void> {
  loading ??= fetch(`${base()}icons/manifest.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: unknown) => {
      const m = j && typeof j === 'object' && 'icons' in j ? (j as { icons: unknown }).icons : j;
      manifest = m && typeof m === 'object' ? (m as Record<string, string>) : {};
    })
    .catch(() => {
      manifest = {};
    })
    .then(() => listeners.forEach((l) => l()));
  return loading;
}

export function iconUrl(resPath: string): string | undefined {
  const file = manifest?.[resPath];
  if (!file) return undefined;
  return /^(https?:|data:|\/)/.test(file) ? file : `${base()}icons/${file.replace(/^icons\//, '')}`;
}

/** Hook: triggers the manifest load and re-renders once it is available. */
export function useIconsReady(): boolean {
  const [ready, setReady] = useState(manifest !== null);
  useEffect(() => {
    if (manifest !== null) return setReady(true);
    const l = () => setReady(true);
    listeners.add(l);
    void loadIcons();
    return () => void listeners.delete(l);
  }, []);
  return ready;
}
