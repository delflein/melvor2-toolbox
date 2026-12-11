/** File System Access API helpers for the "Watch save folder" feature (Chrome / Edge only). */

export const SAVE_FOLDER_HINT = String.raw`%APPDATA%\Games By Malcs\Melvor Idle 2\steam\<id>\saves`;
/**
 * Chrome's folder picker refuses everything under %APPDATA% ("contains system files"). A directory junction in the
 * user's home folder points at the same files and can be picked. The game replaces the save file on every save
 * (write temp file, rename), so a junction to the folder is needed; a link to the file itself would go stale.
 */
export const JUNCTION_COMMAND = String.raw`New-Item -ItemType Junction -Path "$env:USERPROFILE\Melvor 2 Saves" -Target "$env:APPDATA\Games By Malcs\Melvor Idle 2"`;
export const JUNCTION_PICK_HINT = String.raw`%USERPROFILE%\Melvor 2 Saves\steam\<id>\saves`;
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
    return 'The browser refused access to this folder. Chrome blocks folders under AppData; use the junction folder described above, or drag & drop the .sav file.';
  return `Could not open the folder (${e instanceof Error ? e.message : String(e)}). Use drag & drop of the .sav file instead.`;
}
