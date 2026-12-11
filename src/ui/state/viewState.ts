/**
 * Remembered UI state (open tab, selected row, sort, toggles, expanded sections, scroll position) keyed by a string
 * such as "skill:<id>:tab". Pages read it when they mount, so going back / forward or clicking a skill again returns
 * to where the user left it. Kept in memory and mirrored to sessionStorage, so it lasts until the tab or app is closed.
 */
import { useCallback, useState } from 'preact/hooks';

const STORAGE_KEY = 'melvor-toolbox:view-state';
const memory = new Map<string, unknown>();
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) memory.set(k, v);
  } catch {
    /* unreadable: start empty */
  }
}

function scheduleSave(): void {
  const s = storage();
  if (!s || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      s.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(memory)));
    } catch {
      /* quota or private mode: memory only */
    }
  }, 300);
}

export function getViewState<T>(key: string): T | undefined {
  load();
  return memory.get(key) as T | undefined;
}

export function setViewState<T>(key: string, value: T): void {
  load();
  if (value === undefined) memory.delete(key);
  else memory.set(key, value);
  scheduleSave();
}

/** Forget everything (tests). */
export function clearViewState(): void {
  memory.clear();
  loaded = true;
  storage()?.removeItem(STORAGE_KEY);
}

/**
 * Like useState, but remembered under `key`. `forced` (test hooks, route parameters) wins over the remembered value;
 * otherwise the remembered value wins over `fallback`. A null key behaves like plain useState.
 */
export function useViewState<T>(key: string | null, fallback: T, forced?: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    if (forced !== undefined) return forced;
    if (key) {
      const v = getViewState<T>(key);
      if (v !== undefined) return v;
    }
    return fallback;
  });
  const set = useCallback(
    (v: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
        if (key) setViewState(key, next);
        return next;
      });
    },
    [key],
  );
  return [value, set];
}
