import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { parseVersion, isNewer, isAllowedDownloadUrl, pickAsset, cleanupOld, swapExecutable, swapAfterExitScript, launchOutsideJobScript, encodePs, tagFromReleasePage, createUpdater, tagFromReleaseUrl, rateLimitReset, RELEASES_PAGE_URL } = require('../desktop/src/update.cjs');
const { createHash } = require('node:crypto');
const { resolveAppPath, mimeFor } = require('../desktop/src/protocol.cjs');

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'melvor-update-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('versions', () => {
  it('parses tags', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('1.10.0-beta.1')).toEqual([1, 10, 0]);
    expect(parseVersion('latest')).toBeNull();
  });
  it('compares numerically', () => {
    expect(isNewer('v1.0.1', '1.0.0')).toBe(true);
    expect(isNewer('v1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('v1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('v0.9.0', '1.0.0')).toBe(false);
    expect(isNewer('nope', '1.0.0')).toBe(false);
  });
  it('orders pre-releases before their release', () => {
    expect(isNewer('1.3.0', '1.3.0-beta.1')).toBe(true);
    expect(isNewer('1.3.0-beta.1', '1.3.0')).toBe(false);
    expect(isNewer('1.3.0-beta.2', '1.3.0-beta.1')).toBe(true);
    expect(isNewer('1.3.0-beta.10', '1.3.0-beta.9')).toBe(true);
    expect(isNewer('1.3.0-rc.1', '1.3.0-beta.9')).toBe(true);
    expect(isNewer('1.3.0-beta', '1.3.0-beta.1')).toBe(false);
    expect(isNewer('1.3.1-alpha', '1.3.0')).toBe(true);
  });
  it('only allows https downloads from GitHub hosts', () => {
    expect(isAllowedDownloadUrl('https://github.com/delflein/melvor2-toolbox/releases/download/v1/a.exe')).toBe(true);
    expect(isAllowedDownloadUrl('https://objects.githubusercontent.com/x')).toBe(true);
    expect(isAllowedDownloadUrl('https://release-assets.githubusercontent.com/x')).toBe(true);
    expect(isAllowedDownloadUrl('http://github.com/x')).toBe(false);
    expect(isAllowedDownloadUrl('https://evil.test/x')).toBe(false);
    expect(isAllowedDownloadUrl('https://github.com.evil.test/x')).toBe(false);
    expect(isAllowedDownloadUrl('nope')).toBe(false);
  });
  it('picks the portable asset', () => {
    const rel = {
      assets: [
        { name: 'notes.txt', size: 1, browser_download_url: 'u0' },
        { name: 'Melvor2-Toolbox-1.2.0-portable.exe', size: 5, browser_download_url: 'u1' },
      ],
    };
    expect(pickAsset(rel)).toEqual({ name: 'Melvor2-Toolbox-1.2.0-portable.exe', size: 5, url: 'u1' });
    expect(pickAsset({ assets: [] })).toBeNull();
    expect(pickAsset(null)).toBeNull();
  });
});

describe('swapExecutable / cleanupOld', () => {
  it('swaps exe, keeping the old one aside', () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    writeFileSync(`${exe}.new`, 'new');
    swapExecutable(exe);
    expect(readFileSync(exe, 'utf8')).toBe('new');
    expect(readFileSync(`${exe}.old`, 'utf8')).toBe('old');
    expect(existsSync(`${exe}.new`)).toBe(false);
  });
  it('refuses when the download is missing', () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    expect(() => swapExecutable(exe)).toThrow();
    expect(readFileSync(exe, 'utf8')).toBe('old');
  });
  it('removes a leftover .old and tolerates none', async () => {
    const exe = join(dir, 'app.exe');
    expect(await cleanupOld(exe, { tries: 1, delayMs: 1 })).toBe(true);
    writeFileSync(`${exe}.old`, 'x');
    expect(await cleanupOld(exe, { tries: 1, delayMs: 1 })).toBe(true);
    expect(existsSync(`${exe}.old`)).toBe(false);
  });
});

function fakeFetch(release: object, payload: Uint8Array) {
  return async (url: string) => {
    if (url.includes('api.github.com')) return new Response(JSON.stringify(release), { status: 200 });
    return new Response(payload as unknown as BodyInit, { status: 200 });
  };
}

describe('createUpdater', () => {
  const URL_OK = 'https://github.com/delflein/melvor2-toolbox/releases/download/v2.0.0/a.exe';
  const release = (size: number, extra: object = {}) => ({
    tag_name: 'v2.0.0',
    html_url: 'https://example.test/rel',
    assets: [{ name: 'Melvor2-Toolbox-2.0.0-portable.exe', size, browser_download_url: URL_OK, ...extra }],
  });

  it('downloads, becomes ready and installs', async () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    const states: string[] = [];
    const relaunched: string[] = [];
    let quit = 0;
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: fakeFetch(release(4), new Uint8Array([1, 2, 3, 4])),
      onStatus: (s: { state: string }) => states.push(s.state),
      relaunch: (e: string) => relaunched.push(e),
      quit: () => quit++,
    });
    const s = await u.check();
    expect(s.state).toBe('ready');
    expect(states).toContain('downloading');
    expect(await u.install()).toBe(true);
    expect(relaunched).toEqual([exe]);
    expect(quit).toBe(1);
    expect(readFileSync(exe)).toEqual(Buffer.from([1, 2, 3, 4]));
  });
  it('fails cleanly when the target cannot be written, and can retry', async () => {
    const exe = join(dir, 'missing-folder', 'app.exe');
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: fakeFetch(release(4), new Uint8Array([1, 2, 3, 4])),
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('error');
    expect((await u.check()).state).toBe('error'); // not stuck in "running"
  });
  it('verifies the sha256 digest', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const good = createHash('sha256').update(payload).digest('hex');
    const mk = (digest: string) => {
      const exe = join(dir, `app-${digest.slice(7, 11)}.exe`);
      writeFileSync(exe, 'old');
      return {
        exe,
        u: createUpdater({
          currentVersion: '1.0.0',
          exePath: exe,
          fetch: fakeFetch(release(4, { digest }), payload),
          relaunch: () => {},
          quit: () => {},
        }),
      };
    };
    expect((await mk(`sha256:${good}`).u.check()).state).toBe('ready');
    const bad = mk(`sha256:${'0'.repeat(64)}`);
    const s = await bad.u.check();
    expect(s.error).toMatch(/checksum/);
    expect(existsSync(`${bad.exe}.new`)).toBe(false);
  });
  it('refuses downloads from other hosts', async () => {
    const exe = join(dir, 'app.exe');
    const rel = release(4);
    rel.assets[0]!.browser_download_url = 'https://evil.test/a.exe';
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: fakeFetch(rel, new Uint8Array(4)),
      relaunch: () => {},
      quit: () => {},
    });
    expect((await u.check()).error).toMatch(/GitHub/);
  });
  it('swaps after exit when the running exe is locked', async () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    const realFs = require('node:fs');
    const lockedFs = {
      ...realFs,
      renameSync: (from: string, to: string) => {
        if (from === exe) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        return realFs.renameSync(from, to);
      },
    };
    const scheduled: string[] = [];
    let quit = 0;
    let relaunched = 0;
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fs: lockedFs,
      fetch: fakeFetch(release(4), new Uint8Array(4)),
      relaunch: () => void relaunched++,
      swapAfterExit: (e: string) => (scheduled.push(e), true),
      quit: () => quit++,
    });
    expect((await u.check()).state).toBe('ready');
    expect(await u.install()).toBe(true);
    expect(scheduled).toEqual([exe]);
    expect(quit).toBe(1);
    expect(relaunched).toBe(0);
    expect(readFileSync(exe, 'utf8')).toBe('old');
  });
  it('starts the helper through WMI with quoted arguments', () => {
    const script = launchOutsideJobScript("powershell.exe -EncodedCommand X", "C:\Users\O'Neil");
    expect(script).toContain('Invoke-CimMethod -ClassName Win32_Process -MethodName Create');
    expect(script).toContain("CurrentDirectory = 'C:\Users\O''Neil'");
    expect(script).toContain('ShowWindow = [uint16]0');
    expect(Buffer.from(encodePs('a'), 'base64').toString('utf16le')).toBe('a');
  });
  it('builds a swap script with safely quoted paths', () => {
    const script = swapAfterExitScript("C:\Users\O'Neil\app.exe");
    expect(script).toContain("$exe = 'C:\Users\O''Neil\app.exe'");
    expect(script).toContain("$new = 'C:\Users\O''Neil\app.exe.new'");
    expect(script).toContain('--after-update');
  });
  it('does not quit when the relaunch fails', async () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    let quit = 0;
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: fakeFetch(release(4), new Uint8Array([1, 2, 3, 4])),
      relaunch: async () => false,
      quit: () => quit++,
    });
    await u.check();
    expect(await u.install()).toBe(false);
    expect(quit).toBe(0);
  });
  it('rejects a download with the wrong size', async () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: fakeFetch(release(10), new Uint8Array([1, 2])),
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/wrong size/);
    expect(existsSync(`${exe}.new`)).toBe(false);
  });
  it('only reports availability when not portable', async () => {
    const u = createUpdater({
      currentVersion: '1.0.0',
      fetch: fakeFetch(release(4), new Uint8Array([1, 2, 3, 4])),
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s).toMatchObject({ state: 'available', latest: 'v2.0.0', url: 'https://example.test/rel' });
    expect(await u.install()).toBe(false);
  });
  it('is up to date on the same version', async () => {
    const u = createUpdater({
      currentVersion: '2.0.0',
      fetch: fakeFetch(release(4), new Uint8Array(4)),
      relaunch: () => {},
      quit: () => {},
    });
    expect((await u.check()).state).toBe('up-to-date');
  });
  const limited = () =>
    new Response('rate limited', {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) },
    });
  const redirected = (url: string) => {
    const res = new Response('<html></html>', { status: 200 });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };

  it('falls back to the release page when the API limit is used up', async () => {
    const exe = join(dir, 'app.exe');
    writeFileSync(exe, 'old');
    const urls: string[] = [];
    const u = createUpdater({
      currentVersion: '1.0.0',
      exePath: exe,
      fetch: (async (url: string) => {
        urls.push(url);
        if (url.includes('api.github.com')) return limited();
        if (url === RELEASES_PAGE_URL) return redirected('https://github.com/delflein/melvor2-toolbox/releases/tag/v2.1.0');
        return new Response(new Uint8Array(5) as unknown as BodyInit, { status: 200, headers: { 'content-length': '5' } });
      }) as typeof fetch,
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('ready');
    expect(s.latest).toBe('v2.1.0');
    expect(urls[2]).toBe('https://github.com/delflein/melvor2-toolbox/releases/download/v2.1.0/Melvor2-Toolbox-2.1.0-portable.exe');
    expect(readFileSync(`${exe}.new`).length).toBe(5);
  });
  it('reads the version from the page when the redirect address is empty (Electron net.fetch)', async () => {
    const u = createUpdater({
      currentVersion: '1.0.0',
      fetch: (async (url: string) =>
        url.includes('api.github.com')
          ? limited()
          : new Response('<html><meta property="og:url" content="/delflein/melvor2-toolbox/releases/tag/v2.2.0" /></html>', { status: 200 })) as typeof fetch,
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('available');
    expect(s.latest).toBe('v2.2.0');
  });
  it('is up to date via the release page', async () => {
    const u = createUpdater({
      currentVersion: '2.1.0',
      fetch: (async (url: string) =>
        url.includes('api.github.com') ? limited() : redirected('https://github.com/delflein/melvor2-toolbox/releases/tag/v2.1.0')) as typeof fetch,
      relaunch: () => {},
      quit: () => {},
    });
    expect((await u.check()).state).toBe('up-to-date');
  });
  it('explains a used-up limit when the fallback fails too', async () => {
    const u = createUpdater({
      currentVersion: '1.0.0',
      fetch: (async (url: string) => (url.includes('api.github.com') ? limited() : new Response('x', { status: 500 }))) as typeof fetch,
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/hourly limit.*Try again after/);
  });
  it('reports HTTP errors', async () => {
    const u = createUpdater({
      currentVersion: '1.0.0',
      fetch: async () => new Response('x', { status: 403 }),
      relaunch: () => {},
      quit: () => {},
    });
    const s = await u.check();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/403/);
  });
});

describe('release page helpers', () => {
  it('reads the tag from the page itself', () => {
    expect(tagFromReleasePage('<meta property="og:url" content="/delflein/melvor2-toolbox/releases/tag/v1.0.8" />')).toBe('v1.0.8');
    expect(tagFromReleasePage('<a href="/delflein/melvor2-toolbox/releases/tag/v2.0.1">v2.0.1</a>')).toBe('v2.0.1');
    expect(tagFromReleasePage('<meta property="og:url" content="https://evil.test/releases/tag/v9.9.9" />')).toBeNull();
    expect(tagFromReleasePage('nothing here')).toBeNull();
  });
  it('reads the tag from the redirect', () => {
    expect(tagFromReleaseUrl('https://github.com/delflein/melvor2-toolbox/releases/tag/v1.2.3')).toBe('v1.2.3');
    expect(tagFromReleaseUrl('https://github.com/delflein/melvor2-toolbox/releases/latest')).toBeNull();
    expect(tagFromReleaseUrl('https://evil.test/releases/tag/v1.2.3')).toBeNull();
    expect(tagFromReleaseUrl('not a url')).toBeNull();
  });
  it('only treats a used-up limit as a rate limit', () => {
    const at = (status: number, h: Record<string, string>) => rateLimitReset(new Response('', { status, headers: h }));
    expect(at(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '100' })).toBe(100_000);
    expect(at(403, { 'x-ratelimit-remaining': '12' })).toBe(0);
    expect(at(404, { 'x-ratelimit-remaining': '0' })).toBe(0);
    expect(at(429, {})).toBeGreaterThan(Date.now());
  });
});

describe('app protocol', () => {
  const root = join(tmpdir(), 'melvor-web-root');
  it('maps urls inside the root', () => {
    const r = resolveAppPath(root, 'app://toolbox/assets/a.js');
    expect(r).toBe(join(root, 'assets', 'a.js'));
    expect(resolveAppPath(root, 'app://toolbox/')).toBe(join(root, 'index.html'));
    expect(resolveAppPath(root, 'app://toolbox/index.html?x=1#/bank')).toBe(join(root, 'index.html'));
  });
  it('blocks traversal and foreign hosts', () => {
    // Every attempt either maps to a file inside the root (the URL parser clamps dot segments) or is refused.
    for (const p of ['../secret.txt', '%2e%2e/secret.txt', '..%5C..%5Csecret.txt', 'a/..%2F..%2Fx', '..%2F..%2F..%2Fwindows']) {
      const r = resolveAppPath(root, `app://toolbox/${p}`);
      expect(r === null || r.startsWith(root + sep)).toBe(true);
    }
    expect(resolveAppPath(root, 'app://evil/index.html')).toBeNull();
    expect(resolveAppPath(root, 'not a url')).toBeNull();
  });
  it('knows mime types', () => {
    expect(mimeFor('x.wasm')).toBe('application/wasm');
    expect(mimeFor('x.js')).toMatch(/javascript/);
    expect(mimeFor('x.bin')).toBe('application/octet-stream');
  });
});
