/**
 * Back / forward for the desktop app, which has no browser buttons: two buttons in the top bar, plus Alt+Left /
 * Alt+Right and the mouse's side buttons. Routing lives in the URL hash, so every page change is a history entry.
 */
import { useEffect, useState } from 'preact/hooks';

interface NavApi {
  canGoBack: boolean;
  canGoForward: boolean;
  addEventListener(type: 'currententrychange', cb: () => void): void;
  removeEventListener(type: 'currententrychange', cb: () => void): void;
}
const navApi = (): NavApi | undefined => (globalThis as { navigation?: NavApi }).navigation;

export function HistoryNav() {
  const [state, setState] = useState(() => ({ back: navApi()?.canGoBack ?? true, forward: navApi()?.canGoForward ?? true }));

  useEffect(() => {
    const nav = navApi();
    const update = () => setState({ back: nav?.canGoBack ?? true, forward: nav?.canGoForward ?? true });
    nav?.addEventListener('currententrychange', update);
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); history.back(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); history.forward(); }
    };
    // Mouse side buttons: 3 = back, 4 = forward.
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) { e.preventDefault(); history.back(); }
      else if (e.button === 4) { e.preventDefault(); history.forward(); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    return () => {
      nav?.removeEventListener('currententrychange', update);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
    };
  }, []);

  return (
    <span class="history-nav">
      <button class="btn small" aria-label="Back" title="Back (Alt+←)" disabled={!state.back} onClick={() => history.back()}>←</button>
      <button class="btn small" aria-label="Forward" title="Forward (Alt+→)" disabled={!state.forward} onClick={() => history.forward()}>→</button>
    </span>
  );
}
