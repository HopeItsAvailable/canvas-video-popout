'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

test('manifest.json conforms to Manifest V3 requirements', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'Canvas Video Pop-Out');
  assert.ok(manifest.version);
  assert.ok(manifest.description);

  for (const perm of ['storage', 'tabs', 'activeTab', 'declarativeNetRequestWithHostAccess']) {
    assert.ok(manifest.permissions.includes(perm), `missing permission ${perm}`);
  }
  assert.equal(manifest.permissions.includes('scripting'), false, 'unused scripting permission must not be declared');

  const requiredHosts = [
    'https://*.instructure.com/*',
    'https://*.canvas-user-content.com/*',
    'https://canvas.asu.edu/*',
    'https://*.asu.edu/*',
    'https://*.kaltura.com/*',
    'https://*.instructuremedia.com/*',
    'https://*.playposit.com/*',
    'https://*.panopto.com/*',
    'https://*.vimeo.com/*',
    'https://*.youtube.com/*',
    'https://*.youtube-nocookie.com/*'
  ];
  for (const host of requiredHosts) {
    assert.ok(manifest.host_permissions.includes(host), `missing host_permission ${host}`);
  }
  assert.ok(
    manifest.host_permissions.includes('https://*.canvaslms.com/*'),
    'missing host_permission https://*.canvaslms.com/* for Canvas post_message_forwarding subframe'
  );

  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.content_scripts.length, 1);
  assert.equal(manifest.content_scripts[0].all_frames, true);

  for (const host of requiredHosts) {
    assert.ok(
      manifest.content_scripts[0].matches.includes(host),
      `missing content_script match ${host}`
    );
  }
});

test('all referenced icons exist as valid PNGs with matching pixel dimensions', () => {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const [size, rel] of Object.entries(manifest.icons)) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `icon missing: ${rel}`);
    const buf = fs.readFileSync(abs);
    assert.ok(buf.subarray(0, 8).equals(sig), `invalid PNG header: ${rel}`);
    assert.equal(buf.readUInt32BE(16), Number(size));
    assert.equal(buf.readUInt32BE(20), Number(size));
  }
});
