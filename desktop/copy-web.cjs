'use strict';
// Copies the web build (../dist) into desktop/web, which the app serves and electron-builder packs.
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'dist');
const dest = path.join(__dirname, 'web');
if (!fs.existsSync(path.join(src, 'index.html'))) {
  console.error('dist/index.html is missing: run "npm run build" in the repo root first.');
  process.exit(1);
}
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(src, dest, { recursive: true });
console.log(`Copied ${src} -> ${dest}`);
