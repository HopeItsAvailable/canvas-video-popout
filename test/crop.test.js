'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crop = require('../src/lib/crop.js');

test('normalizeCropRect normalizes any corner order, clamps to viewport, and rejects tiny boxes', () => {
  const viewport = { width: 960, height: 600 };

  assert.equal(crop.MIN_CROP_SIZE, 32);

  // Top-left to bottom-right
  assert.deepEqual(
    crop.normalizeCropRect({ x: 100, y: 80 }, { x: 740, y: 440 }, viewport),
    { x: 100, y: 80, width: 640, height: 360, baseWidth: 960, baseHeight: 600 }
  );

  // Bottom-right to top-left (reversed drag/click order)
  assert.deepEqual(
    crop.normalizeCropRect({ x: 740, y: 440 }, { x: 100, y: 80 }, viewport),
    { x: 100, y: 80, width: 640, height: 360, baseWidth: 960, baseHeight: 600 }
  );

  // Bottom-left to top-right
  assert.deepEqual(
    crop.normalizeCropRect({ x: 100, y: 440 }, { x: 740, y: 80 }, viewport),
    { x: 100, y: 80, width: 640, height: 360, baseWidth: 960, baseHeight: 600 }
  );

  // Clamps out-of-bounds coordinates
  assert.deepEqual(
    crop.normalizeCropRect({ x: -50, y: -20 }, { x: 1200, y: 800 }, viewport),
    { x: 0, y: 0, width: 960, height: 600, baseWidth: 960, baseHeight: 600 }
  );

  // Exact minimum size (32x32) is accepted
  assert.deepEqual(
    crop.normalizeCropRect({ x: 100, y: 100 }, { x: 132, y: 132 }, viewport),
    { x: 100, y: 100, width: 32, height: 32, baseWidth: 960, baseHeight: 600 }
  );

  // Too narrow or too short (< 32px) is rejected
  assert.equal(crop.normalizeCropRect({ x: 100, y: 100 }, { x: 131, y: 200 }, viewport), null);
  assert.equal(crop.normalizeCropRect({ x: 100, y: 100 }, { x: 200, y: 131 }, viewport), null);
  assert.equal(crop.normalizeCropRect({ x: 100, y: 100 }, { x: 100, y: 100 }, viewport), null);

  // Invalid inputs return null
  assert.equal(crop.normalizeCropRect(null, { x: 100, y: 100 }, viewport), null);
  assert.equal(crop.normalizeCropRect({ x: NaN, y: 0 }, { x: 100, y: 100 }, viewport), null);
  assert.equal(crop.normalizeCropRect({ x: 0, y: 0 }, { x: 100, y: 100 }, { width: 0, height: 600 }), null);
});

test('computeCropTransform scales cropped region uniformly, centers it, and generates clip-path inset', () => {
  const rect = { x: 160, y: 120, width: 640, height: 360, baseWidth: 960, baseHeight: 600 };

  // Same viewport (960x600): width ratio = 1.5, height ratio = 1.6667 -> scale = 1.5
  const sameVp = crop.computeCropTransform(rect, { width: 960, height: 600 });
  assert.equal(sameVp.scale, 1.5);
  assert.equal(sameVp.baseWidth, 960);
  assert.equal(sameVp.baseHeight, 600);
  // scaledW = 960 -> centered X = 0 - 160 * 1.5 = -240
  assert.equal(sameVp.offsetX, -240);
  // scaledH = 540 -> centered Y = (600 - 540) / 2 - 120 * 1.5 = 30 - 180 = -150
  assert.equal(sameVp.offsetY, -150);
  assert.deepEqual(sameVp.clipInset, { top: 120, right: 160, bottom: 120, left: 160 });
  assert.equal(sameVp.transform, 'translate(-240px, -150px) scale(1.5)');
  assert.equal(sameVp.clipPath, 'inset(120px 160px 120px 160px)');

  // Resized to exact crop size (640x360): scale = 1, offsetX = -160, offsetY = -120
  const exactVp = crop.computeCropTransform(rect, { width: 640, height: 360 });
  assert.equal(exactVp.scale, 1);
  assert.equal(exactVp.offsetX, -160);
  assert.equal(exactVp.offsetY, -120);
  assert.equal(exactVp.transform, 'translate(-160px, -120px) scale(1)');

  // Resized to wide viewport (1600x720): height limits scale = 2
  const wideVp = crop.computeCropTransform(rect, { width: 1600, height: 720 });
  assert.equal(wideVp.scale, 2);
  // scaledW = 1280 -> (1600 - 1280)/2 - 160*2 = 160 - 320 = -160
  assert.equal(wideVp.offsetX, -160);
  // scaledH = 720 -> 0 - 120*2 = -240
  assert.equal(wideVp.offsetY, -240);
  assert.equal(wideVp.transform, 'translate(-160px, -240px) scale(2)');

  // Invalid inputs return null
  assert.equal(crop.computeCropTransform(null, { width: 960, height: 600 }), null);
  assert.equal(crop.computeCropTransform(rect, { width: 0, height: 600 }), null);
});

test('computeShrunkWindowBounds preserves browser chrome overhead, shifts origin, and enforces minBounds', () => {
  const cropRect = { x: 160, y: 100, width: 640, height: 360, baseWidth: 960, baseHeight: 600 };
  const currentWindow = { width: 976, height: 638, left: 120, top: 80 };
  const viewport = { width: 960, height: 600 };
  const minBounds = { width: 420, height: 280 };

  // frameW = 16, frameH = 38 -> target 656x398 at (280, 180)
  assert.deepEqual(
    crop.computeShrunkWindowBounds(cropRect, currentWindow, viewport, minBounds),
    { width: 656, height: 398, left: 280, top: 180 }
  );

  // Small crop enforces minBounds
  const tinyCrop = { x: 50, y: 40, width: 200, height: 150, baseWidth: 960, baseHeight: 600 };
  assert.deepEqual(
    crop.computeShrunkWindowBounds(tinyCrop, currentWindow, viewport, minBounds),
    { width: 420, height: 280, left: 170, top: 120 }
  );

  // Omits left/top when window coordinates are not finite
  assert.deepEqual(
    crop.computeShrunkWindowBounds(cropRect, { width: 976, height: 638 }, viewport, minBounds),
    { width: 656, height: 398 }
  );

  // Clamps negative resulting left/top to 0
  assert.deepEqual(
    crop.computeShrunkWindowBounds(
      { x: 10, y: 10, width: 500, height: 300, baseWidth: 960, baseHeight: 600 },
      { width: 960, height: 600, left: -100, top: -50 },
      viewport,
      minBounds
    ),
    { width: 500, height: 300, left: 0, top: 0 }
  );

  // Invalid inputs return null
  assert.equal(crop.computeShrunkWindowBounds(null, currentWindow, viewport, minBounds), null);
  assert.equal(crop.computeShrunkWindowBounds(cropRect, null, viewport, minBounds), null);
});
