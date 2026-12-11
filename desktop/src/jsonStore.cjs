'use strict';
const fs = require('node:fs');
const path = require('node:path');

/**
 * Tiny JSON file store. Reads never throw (missing or corrupt file gives the fallback);
 * writes are atomic enough for settings (write temp, rename).
 * @template T
 * @param {string} file
 * @param {T} fallback
 * @returns {T}
 */
function readJson(file, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? { ...fallback, ...v } : fallback;
  } catch {
    return fallback;
  }
}

/**
 * @param {string} file
 * @param {unknown} value
 */
function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* settings are best effort */
  }
}

module.exports = { readJson, writeJson };
