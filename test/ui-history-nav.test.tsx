import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { Layout } from '../src/ui/components/Layout.tsx';
import type { DesktopState } from '../src/ui/state/desktop.ts';

const desktop: DesktopState = {
  version: '1.0.1', watch: null, update: null,
  chooseFolder: async () => {}, resetFolder: async () => {}, checkForUpdates: async () => {}, installUpdate: async () => {},
};

describe.skipIf(!fixturesAvailable())('back / forward in the desktop app', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const page = <Layout route={{ name: 'dashboard' }}><p>page</p></Layout>;
  it('desktop app: back and forward buttons in the top bar', () => {
    const html = renderWithApp(page, fx, { desktop });
    expect(html).toContain('aria-label="Back"');
    expect(html).toContain('aria-label="Forward"');
  });
  it('browser: no extra buttons (the browser has its own)', () => {
    const html = renderWithApp(page, fx);
    expect(html).not.toContain('aria-label="Back"');
  });
});
