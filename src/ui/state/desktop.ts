/** Typed access to the bridge the desktop app injects as `window.melvorDesktop` (undefined in a browser). */

export interface DesktopSave {
  name: string;
  path: string;
  mtimeMs: number;
  bytes: Uint8Array;
}

export interface DesktopWatchStatus {
  root: string;
  folders: string[];
  lastFile?: string;
  lastMtime?: number;
  error?: string;
}

export interface DesktopUpdateStatus {
  state: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';
  current: string;
  latest?: string;
  url?: string;
  /** 0..1 while downloading. */
  progress?: number;
  error?: string;
  /** Only the portable exe can update itself. */
  portable: boolean;
}

export interface DesktopBridge {
  version: string;
  getLatestSave(): Promise<DesktopSave | null>;
  onSave(cb: (save: DesktopSave) => void): () => void;
  getWatchStatus(): Promise<DesktopWatchStatus>;
  onWatchStatus(cb: (s: DesktopWatchStatus) => void): () => void;
  chooseFolder(): Promise<DesktopWatchStatus>;
  resetFolder(): Promise<DesktopWatchStatus>;
  getUpdateStatus(): Promise<DesktopUpdateStatus>;
  onUpdateStatus(cb: (s: DesktopUpdateStatus) => void): () => void;
  checkForUpdates(): Promise<DesktopUpdateStatus>;
  installUpdate(): Promise<boolean>;
}

export function getDesktop(): DesktopBridge | undefined {
  return (globalThis as { melvorDesktop?: DesktopBridge }).melvorDesktop;
}

/** What pages see: null in the browser. */
export interface DesktopState {
  version: string;
  watch: DesktopWatchStatus | null;
  update: DesktopUpdateStatus | null;
  chooseFolder(): Promise<void>;
  resetFolder(): Promise<void>;
  checkForUpdates(): Promise<void>;
  installUpdate(): Promise<void>;
}
