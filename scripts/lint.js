#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const errors = [];

function fail(msg) {
  errors.push(msg);
}

function walkFiles(dir, predicate, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.no-mistakes') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function checkJsSyntax() {
  const jsFiles = walkFiles(ROOT, (f) => f.endsWith('.js')).sort();
  if (jsFiles.length === 0) {
    fail('No .js files found to lint.');
    return;
  }

  for (const file of jsFiles) {
    const rel = path.relative(ROOT, file);
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
      fail(`Syntax error in ${rel}: ${err.stderr ? err.stderr.toString().trim() : err.message}`);
    }

    const src = fs.readFileSync(file, 'utf8');
    // Check MV3 extension code (excluding test/ and scripts/) for unsafe patterns.
    if (!rel.startsWith('test' + path.sep) && !rel.startsWith('scripts' + path.sep)) {
      if (/\beval\s*\(/.test(src) || /\bnew\s+Function\s*\(/.test(src)) {
        fail(`Disallowed dynamic code evaluation in ${rel}`);
      }
      if (/\.then\s*\(/.test(src)) {
        fail(`Use async/await instead of .then() chains in ${rel}`);
      }
      if (/chrome\.windows\.query\s*\(/.test(src)) {
        fail(`chrome.windows.query does not exist in MV3 (${rel})`);
      }
      if (/chrome\.browserAction\b/.test(src)) {
        fail(`Manifest V2 chrome.browserAction found in ${rel}`);
      }
    }
  }
  console.log(`Checked syntax on ${jsFiles.length} JavaScript files.`);
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    return null;
  }
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return null;
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function checkManifest() {
  const manifestPath = path.join(ROOT, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fail('Missing manifest.json');
    return;
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    fail(`Invalid JSON in manifest.json: ${err.message}`);
    return;
  }

  if (manifest.manifest_version !== 3) {
    fail(`manifest_version must be 3, got ${manifest.manifest_version}`);
  }
  for (const field of ['name', 'version', 'description']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].trim()) {
      fail(`manifest.json missing non-empty "${field}"`);
    }
  }

  // Disallowed MV2 keys
  for (const mv2Key of ['browser_action', 'page_action']) {
    if (mv2Key in manifest) {
      fail(`manifest.json contains deprecated MV2 key "${mv2Key}"`);
    }
  }
  if (manifest.background && 'scripts' in manifest.background) {
    fail('manifest.json background.scripts is MV2; use background.service_worker');
  }

  // Required permissions
  const requiredPerms = ['storage', 'tabs', 'activeTab', 'declarativeNetRequestWithHostAccess'];
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const p of requiredPerms) {
    if (!perms.includes(p)) {
      fail(`manifest.json permissions missing "${p}"`);
    }
  }

  if (!Array.isArray(manifest.host_permissions) || manifest.host_permissions.length === 0) {
    fail('manifest.json must declare host_permissions');
  }

  // Service worker
  const sw = manifest.background && manifest.background.service_worker;
  if (!sw || !fs.existsSync(path.join(ROOT, sw))) {
    fail(`manifest.json service_worker missing on disk: ${sw}`);
  }

  // Content scripts
  if (!Array.isArray(manifest.content_scripts) || manifest.content_scripts.length === 0) {
    fail('manifest.json must declare content_scripts');
  } else {
    for (const cs of manifest.content_scripts) {
      if (!cs.all_frames) {
        fail('manifest.json content_scripts entry must set all_frames: true');
      }
      if (!Array.isArray(cs.js) || cs.js.length === 0) {
        fail('manifest.json content_scripts entry missing js array');
      } else {
        for (const jsFile of cs.js) {
          if (!fs.existsSync(path.join(ROOT, jsFile))) {
            fail(`manifest.json content script missing on disk: ${jsFile}`);
          }
        }
      }
    }
  }

  // Icons verification
  const iconMaps = [];
  if (manifest.icons) iconMaps.push(['icons', manifest.icons]);
  if (manifest.action && manifest.action.default_icon) {
    iconMaps.push(['action.default_icon', manifest.action.default_icon]);
  }
  for (const [label, map] of iconMaps) {
    for (const [sizeKey, relPath] of Object.entries(map)) {
      const absPath = path.join(ROOT, relPath);
      if (!fs.existsSync(absPath)) {
        fail(`manifest.json ${label}[${sizeKey}] file missing: ${relPath}`);
        continue;
      }
      const dims = readPngDimensions(absPath);
      const expected = Number(sizeKey);
      if (!dims) {
        fail(`manifest.json ${label}[${sizeKey}] is not a valid PNG: ${relPath}`);
      } else if (dims.width !== expected || dims.height !== expected) {
        fail(
          `manifest.json ${label}[${sizeKey}] dimensions mismatch: expected ${expected}x${expected}, got ${dims.width}x${dims.height}`
        );
      }
    }
  }

  console.log('Validated manifest.json (MV3 schema, permissions, scripts, and PNG icons).');
}

function checkHtmlFiles() {
  const htmlFiles = walkFiles(ROOT, (f) => f.endsWith('.html')).sort();
  for (const file of htmlFiles) {
    const rel = path.relative(ROOT, file);
    const html = fs.readFileSync(file, 'utf8');

    // Disallow inline scripts in MV3 extension pages
    const scriptMatches = html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi);
    for (const m of scriptMatches) {
      const attrs = m[1] || '';
      const body = (m[2] || '').trim();
      const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
      if (!srcMatch && body.length > 0) {
        fail(`Inline <script> disallowed by MV3 CSP in ${rel}`);
      }
      if (srcMatch) {
        const target = path.resolve(path.dirname(file), srcMatch[1]);
        if (!fs.existsSync(target)) {
          fail(`Missing script target "${srcMatch[1]}" referenced in ${rel}`);
        }
      }
    }

    // Disallow inline event handlers (onclick=, onload=, etc.)
    if (/\son[a-z]+\s*=/i.test(html)) {
      fail(`Inline event handler disallowed by MV3 CSP in ${rel}`);
    }

    // Verify stylesheet hrefs exist
    const linkMatches = html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi);
    for (const m of linkMatches) {
      const target = path.resolve(path.dirname(file), m[1]);
      if (!fs.existsSync(target)) {
        fail(`Missing stylesheet "${m[1]}" referenced in ${rel}`);
      }
    }
  }
  console.log(`Validated ${htmlFiles.length} HTML file(s) for MV3 CSP and asset references.`);
}

checkJsSyntax();
checkManifest();
checkHtmlFiles();

if (errors.length > 0) {
  console.error('\nLint failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log('Lint passed cleanly.');
