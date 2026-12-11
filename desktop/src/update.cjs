'use strict';
const nodeFs = require('node:fs');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const RELEASES_URL = 'https://api.github.com/repos/delflein/melvor2-toolbox/releases/latest';
/** The release page redirects to /releases/tag/<tag>. Not part of GitHub's API, so not under its hourly limit. */
const RELEASES_PAGE_URL = 'https://github.com/delflein/melvor2-toolbox/releases/latest';
const DOWNLOAD_BASE_URL = 'https://github.com/delflein/melvor2-toolbox/releases/download';
const USER_AGENT = 'melvor2-toolbox-desktop';
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 15_000;
/** A download is aborted when no data arrives for this long. */
const STALL_TIMEOUT_MS = 30_000;
const DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

/**
 * @typedef {{
 *   state: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error',
 *   current: string,
 *   latest?: string,
 *   url?: string,
 *   progress?: number,
 *   error?: string,
 *   portable: boolean,
 * }} UpdateStatus
 */

/**
 * Parse "v1.2.3" / "1.2.3" (a pre-release or build suffix is ignored). Null if not a version.
 * @param {string} s
 * @returns {[number, number, number] | null}
 */
function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(s ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Pre-release identifiers ("beta.1" gives ['beta', '1']); null when there is none. */
function preRelease(s) {
  const m = /^v?\d+\.\d+\.\d+-([0-9A-Za-z.-]+)/.exec(String(s ?? '').trim());
  return m ? m[1].split('.') : null;
}

/**
 * Semver order: -1, 0 or 1; null if either side is not a version. A pre-release sorts before its release.
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  const p = preRelease(a);
  const q = preRelease(b);
  if (!p && !q) return 0;
  if (!p) return 1;
  if (!q) return -1;
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    if (p[i] === q[i]) continue;
    const n = /^\d+$/.test(p[i]);
    const m = /^\d+$/.test(q[i]);
    if (n && m) return Number(p[i]) > Number(q[i]) ? 1 : -1;
    if (n) return -1;
    if (m) return 1;
    return p[i] > q[i] ? 1 : -1;
  }
  return 0;
}

/** True if `latest` is a higher version than `current`. */
function isNewer(latest, current) {
  return compareVersions(latest, current) === 1;
}

/** Only https downloads from GitHub's own hosts are accepted. */
function isAllowedDownloadUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && DOWNLOAD_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * The portable exe among a release's assets.
 * @param {{ assets?: { name: string, size: number, browser_download_url: string, digest?: string | null }[] } | null | undefined} release
 */
function pickAsset(release) {
  const a = (release?.assets ?? []).find((x) => typeof x.name === 'string' && x.name.endsWith('-portable.exe'));
  if (!a) return null;
  const m = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest ?? ''));
  return { name: a.name, size: a.size, url: a.browser_download_url, sha256: m ? m[1].toLowerCase() : undefined };
}

/** The release tag a /releases/tag/<tag> url points at; null for anything else. */
function tagFromReleaseUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'github.com') return null;
    const m = /\/releases\/tag\/([^/?#]+)$/.exec(u.pathname);
    const tag = m ? decodeURIComponent(m[1]) : '';
    return parseVersion(tag) ? tag : null;
  } catch {
    return null;
  }
}

/** The release tag a release page names (its og:url, else its first tag link); null when there is none. */
function tagFromReleasePage(html) {
  const text = String(html ?? '');
  const og = /<meta property="og:url" content="([^"]+)"/.exec(text);
  const fromOg = og ? tagFromReleaseUrl(new URL(og[1], 'https://github.com').href) : null;
  if (fromOg) return fromOg;
  const link = /\/delflein\/melvor2-toolbox\/releases\/tag\/([^"'?#/<>\s]+)/.exec(text);
  return link ? tagFromReleaseUrl(`https://github.com/delflein/melvor2-toolbox/releases/tag/${link[1]}`) : null;
}

/** The portable exe of a tag, named as the release build names it. Size and checksum are unknown here. */
function assetForTag(tag) {
  const version = String(tag).replace(/^v/, '');
  const name = `Melvor2-Toolbox-${version}-portable.exe`;
  return { name, size: undefined, url: `${DOWNLOAD_BASE_URL}/${encodeURIComponent(tag)}/${name}`, sha256: undefined };
}

/**
 * GitHub allows 60 API requests an hour per IP without a login. When that is used up it answers 403 or 429
 * with x-ratelimit-remaining 0. Returns the time the limit resets (ms), or 0 when it is not a rate limit.
 * @param {Response} res
 */
function rateLimitReset(res) {
  if (res.status !== 403 && res.status !== 429) return 0;
  const remaining = res.headers.get('x-ratelimit-remaining');
  if (res.status === 403 && remaining !== '0') return 0;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;
  const retry = Number(res.headers.get('retry-after'));
  return Date.now() + (Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60 * 60 * 1000);
}

function clockTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Remove a leftover `<exe>.old` from an earlier update. Never throws. */
async function cleanupOld(exe, opts = {}) {
  const fs = opts.fs ?? nodeFs;
  const tries = opts.tries ?? 5;
  const delayMs = opts.delayMs ?? 1000;
  const file = `${exe}.old`;
  for (let i = 0; i < tries; i++) {
    try {
      if (!fs.existsSync(file)) return true;
      fs.unlinkSync(file);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return false;
}

/**
 * Swap a downloaded update into place: `<exe>` becomes `<exe>.old`, `<exe>.new` becomes `<exe>`.
 * Renaming a running exe is allowed on Windows. Rolls back if the second rename fails.
 */
function swapExecutable(exe, fs = nodeFs) {
  const next = `${exe}.new`;
  const old = `${exe}.old`;
  if (!fs.existsSync(next)) throw new Error('The downloaded update is missing');
  try {
    if (fs.existsSync(old)) fs.unlinkSync(old);
  } catch {
    /* rename below will report a real problem */
  }
  fs.renameSync(exe, old);
  try {
    fs.renameSync(next, exe);
  } catch (e) {
    fs.renameSync(old, exe);
    throw e;
  }
}

/** A PowerShell single-quoted string literal. */
function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/**
 * PowerShell that finishes an update once the app has closed. The portable launcher keeps its own exe open
 * while the app runs, so the swap has to wait: it retries renaming <exe> to <exe>.old for up to a minute,
 * moves <exe>.new into place (rolling back on failure) and starts the app again. If the exe never frees
 * up, the old version is started so the user is not left without the app.
 * @param {string} exe
 */
function swapAfterExitScript(exe, logFile) {
  return [
    '$ErrorActionPreference = "Stop"',
    "$exe = " + psQuote(exe),
    "$new = " + psQuote(exe + '.new'),
    "$old = " + psQuote(exe + '.old'),
    "$log = " + psQuote(logFile || ''),
    'function Write-Log($m) { if ($log) { try { Add-Content -LiteralPath $log -Value ("{0:u} {1}" -f (Get-Date), $m) } catch {} } }',
    'Write-Log "waiting for $exe to close"',
    '$moved = $false',
    'for ($i = 0; $i -lt 120 -and -not $moved; $i++) {',
    '  try {',
    '    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }',
    '    Move-Item -LiteralPath $exe -Destination $old',
    '    $moved = $true',
    '  } catch { Start-Sleep -Milliseconds 500 }',
    '}',
    'if ($moved) {',
    '  try { Move-Item -LiteralPath $new -Destination $exe; Write-Log "swapped" }',
    '  catch { Write-Log "swap failed: $_"; Move-Item -LiteralPath $old -Destination $exe; Start-Process -FilePath $exe; exit 1 }',
    "  try { Start-Process -FilePath $exe -ArgumentList '--after-update'; Write-Log 'started the new version' } catch { Write-Log \"start failed: $_\" }",
    '} else { Write-Log "the exe stayed locked; starting the old version"; Start-Process -FilePath $exe }',
  ].join('\n');
}

/**
 * PowerShell that starts `commandLine` through WMI and exits 0 when that worked. The portable launcher runs the
 * app inside a Windows job; processes started normally stay in it and can be killed with it when the app
 * closes. A process created by WMI is not part of the job.
 * @param {string} commandLine
 * @param {string} cwd
 */
function launchOutsideJobScript(commandLine, cwd) {
  return [
    '$ErrorActionPreference = "Stop"',
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ' + psQuote(commandLine) + '; CurrentDirectory = ' + psQuote(cwd) + '; ProcessStartupInformation = $si }',
    'if ($r.ReturnValue -ne 0) { exit 2 }',
    'exit 0',
  ].join('\n');
}

/** PowerShell -EncodedCommand payload (UTF-16LE, base64). */
const encodePs = (script) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * @param {{
 *   currentVersion: string,
 *   exePath?: string,
 *   fetch?: typeof fetch,
 *   fs?: typeof nodeFs,
 *   onStatus?: (s: UpdateStatus) => void,
 *   relaunch: (exe: string) => boolean | void | Promise<boolean | void>,
 *   swapAfterExit?: (exe: string) => boolean | Promise<boolean>,
 *   quit: () => void,
 * }} opts
 */
function createUpdater(opts) {
  const fs = opts.fs ?? nodeFs;
  const doFetch = opts.fetch ?? globalThis.fetch;
  const exe = opts.exePath || '';
  const portable = !!exe;
  /** @type {UpdateStatus} */
  let status = { state: 'idle', current: opts.currentVersion, portable };
  /** @type {NodeJS.Timeout | null} */
  let timer = null;
  /** @type {NodeJS.Timeout | null} */
  let first = null;
  let running = false;

  const set = (patch) => {
    status = { ...status, ...patch };
    opts.onStatus?.(status);
  };

  async function download(asset) {
    const target = `${exe}.new`;
    if (!isAllowedDownloadUrl(asset.url)) throw new Error('The update is not hosted on GitHub; refusing to download it');
    set({ state: 'downloading', progress: 0, error: undefined });
    const ctrl = new AbortController();
    /** @type {NodeJS.Timeout | null} */
    let stall = null;
    const arm = () => {
      if (stall) clearTimeout(stall);
      stall = setTimeout(() => ctrl.abort(new Error('The download stalled')), STALL_TIMEOUT_MS);
    };
    arm();
    try {
      const res = await doFetch(asset.url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
      if (res.url && !isAllowedDownloadUrl(res.url)) throw new Error('The download was redirected away from GitHub');
      const length = Number(res.headers?.get?.('content-length'));
      const expected = asset.size ?? (Number.isFinite(length) && length > 0 ? length : undefined);
      const hash = crypto.createHash('sha256');
      let got = 0;
      let lastPct = -1;
      const meter = new Transform({
        transform(chunk, _enc, cb) {
          arm();
          got += chunk.length;
          hash.update(chunk);
          const pct = expected ? Math.min(100, Math.floor((got / expected) * 100)) : 0;
          if (pct !== lastPct) {
            lastPct = pct;
            set({ progress: pct / 100 });
          }
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(target), { signal: ctrl.signal });
      if (expected !== undefined && got !== expected) throw new Error(`Downloaded file has the wrong size (${got} of ${expected} bytes)`);
      if (got === 0) throw new Error('The download was empty');
      if (asset.sha256 && hash.digest('hex') !== asset.sha256) throw new Error('Downloaded file does not match its checksum');
    } catch (e) {
      try {
        fs.rmSync(target, { force: true });
      } catch {
        /* ignore */
      }
      throw e;
    } finally {
      if (stall) clearTimeout(stall);
    }
  }

  /** Latest release from the API: tag, page and the portable asset with size and checksum. */
  async function fromApi() {
    const res = await doFetch(RELEASES_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) {
      const reset = rateLimitReset(res);
      const err = new Error(`GitHub answered HTTP ${res.status}`);
      if (reset) Object.assign(err, { rateLimitedUntil: reset });
      throw err;
    }
    const rel = await res.json();
    return { tag: String(rel.tag_name ?? ''), url: rel.html_url, asset: pickAsset(rel) };
  }

  /** Latest release from the release page redirect. Used when the API fails, e.g. its hourly limit is used up. */
  async function fromPage() {
    const res = await doFetch(RELEASES_PAGE_URL, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
    // Electron's net.fetch leaves res.url empty after a redirect: then read the release page itself.
    let tag = tagFromReleaseUrl(res.url);
    if (!tag) tag = tagFromReleasePage(await res.text());
    if (!tag) throw new Error('Could not read the latest version from GitHub');
    return { tag, url: `https://github.com/delflein/melvor2-toolbox/releases/tag/${encodeURIComponent(tag)}`, asset: assetForTag(tag) };
  }

  async function latestRelease() {
    try {
      return await fromApi();
    } catch (apiErr) {
      try {
        return await fromPage();
      } catch {
        const until = /** @type {any} */ (apiErr)?.rateLimitedUntil;
        if (until) throw new Error(`GitHub's hourly limit for update checks is used up. Try again after ${clockTime(until)}`);
        throw apiErr;
      }
    }
  }

  async function check() {
    if (running || status.state === 'ready') return status;
    running = true;
    set({ state: 'checking', error: undefined });
    try {
      const rel = await latestRelease();
      const tag = rel.tag;
      if (!isNewer(tag, opts.currentVersion)) {
        set({ state: 'up-to-date', latest: tag || undefined, url: rel.url });
        return status;
      }
      set({ latest: tag, url: rel.url });
      const asset = rel.asset;
      if (!portable || !asset) {
        set({ state: 'available' });
        return status;
      }
      await download(asset);
      set({ state: 'ready', progress: 1 });
    } catch (e) {
      set({ state: 'error', error: e instanceof Error ? e.message : String(e) });
    } finally {
      running = false;
    }
    return status;
  }

  return {
    getStatus: () => status,
    check,
    /** Check after `FIRST_CHECK_MS`, then every 6 hours. */
    start() {
      first = setTimeout(() => void check(), FIRST_CHECK_MS);
      timer = setInterval(() => void check(), CHECK_EVERY_MS);
    },
    stop() {
      if (first) clearTimeout(first);
      if (timer) clearInterval(timer);
    },
    async install() {
      if (status.state !== 'ready' || !portable) return false;
      try {
        swapExecutable(exe, fs);
      } catch (e) {
        // The portable launcher holds its exe open while the app runs: swap once the app has closed.
        if (opts.swapAfterExit && fs.existsSync(`${exe}.new`) && (await opts.swapAfterExit(exe))) {
          opts.quit();
          return true;
        }
        set({ state: 'error', error: `Could not install the update: ${e instanceof Error ? e.message : String(e)}` });
        return false;
      }
      if ((await opts.relaunch(exe)) === false) {
        set({ state: 'error', error: `The updated app could not be started. It is at ${exe}` });
        return false;
      }
      opts.quit();
      return true;
    },
  };
}

module.exports = {
  RELEASES_URL,
  RELEASES_PAGE_URL,
  USER_AGENT,
  tagFromReleaseUrl,
  assetForTag,
  rateLimitReset,
  parseVersion,
  compareVersions,
  isAllowedDownloadUrl,
  isNewer,
  pickAsset,
  cleanupOld,
  swapExecutable,
  swapAfterExitScript,
  launchOutsideJobScript,
  encodePs,
  tagFromReleasePage,
  createUpdater,
};
