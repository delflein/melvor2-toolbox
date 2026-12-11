'use strict';
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** @param {string} file */
function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Map a request URL onto a file below `root`. Returns null for anything outside the root,
 * for malformed URLs and for other hosts.
 * @param {string} root absolute directory that is served
 * @param {string} url e.g. app://toolbox/assets/index.js
 * @param {string} [host]
 * @returns {string | null}
 */
function resolveAppPath(root, url, host = 'toolbox') {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== host) return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const base = path.resolve(root);
  const full = path.resolve(base, '.' + path.sep + rel.replace(/^[/\\]+/, ''));
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  return full;
}

module.exports = { resolveAppPath, mimeFor };
