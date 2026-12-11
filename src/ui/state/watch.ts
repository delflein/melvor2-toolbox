/** File System Access API helpers for the "Watch save folder" feature (Chrome / Edge only). */

export const SAVE_FOLDER_HINT = String.raw`%APPDATA%\Games By Malcs\Melvor Idle 2\steam\<id>\saves`;
export const POLL_MS = 5000;

type PermHandle = FileSystemDirectoryHandle & {
  queryPermission(d: { mode: 'read' }): Promise<PermissionState>;
  requestPermission(d: { mode: 'read' }): Promise<PermissionState>;
  entries(): AsyncIterable<[string, FileSystemHandle]>;
};

export const supportsFolderWatch = () => typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';

export async function pickFolder(): Promise<FileSystemDirectoryHandle> {
  const pick = (globalThis as unknown as { showDirectoryPicker(o?: object): Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  return pick.call(globalThis, { id: 'melvor-saves', mode: 'read' });
}

export async function permissionState(h: FileSystemDirectoryHandle): Promise<PermissionState> {
  return (h as PermHandle).queryPermission({ mode: 'read' });
}
/** Must be called from a user gesture. */
export async function requestPermission(h: FileSystemDirectoryHandle): Promise<boolean> {
  return (await (h as PermHandle).requestPermission({ mode: 'read' })) === 'granted';
}

export interface NewestSave {
  name: string;
  lastModified: number;
  file: File;
}

/** Newest `save_*.sav` in the folder by lastModified (null if none). */
export async function newestSave(dir: FileSystemDirectoryHandle): Promise<NewestSave | null> {
  let best: NewestSave | null = null;
  for await (const [name, h] of (dir as PermHandle).entries()) {
    if (h.kind !== 'file' || !/^save_.*\.sav$/i.test(name)) continue;
    const file = await (h as FileSystemFileHandle).getFile();
    if (!best || file.lastModified > best.lastModified) best = { name, lastModified: file.lastModified, file };
  }
  return best;
}

export function describeFolderError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'AbortError') return '';
  if (name === 'SecurityError' || name === 'NotAllowedError')
    return 'The browser refused access to this folder (Chrome blocks some system folders). Use drag & drop of the .sav file instead.';
  return `Could not open the folder (${e instanceof Error ? e.message : String(e)}). Use drag & drop of the .sav file instead.`;
}
