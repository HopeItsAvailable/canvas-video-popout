'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const drag = require('../src/lib/drag.js');
const { createMockWindow } = require('./helpers/mock-dom.js');

test('clampPosition clamps coordinates inside visible bounds and handles degenerate bounds', () => {
  const bounds = { minX: 8, minY: 8, maxX: 480, maxY: 260 };
  assert.deepEqual(drag.clampPosition(-50, -20, bounds), { x: 8, y: 8 });
  assert.deepEqual(drag.clampPosition(999, 999, bounds), { x: 480, y: 260 });
  assert.deepEqual(drag.clampPosition(120.4, 88.6, bounds), { x: 120, y: 89 });
  assert.deepEqual(drag.clampPosition(NaN, Infinity, bounds), { x: 8, y: 8 });

  // When container is narrower than element + margins, clamp cleanly to minX/minY
  assert.deepEqual(drag.clampPosition(100, 100, { minX: 8, minY: 8, maxX: 2, maxY: 4 }), { x: 8, y: 8 });
});

test('attachDraggable enforces >= 4px drag threshold so sub-threshold pointer jitter still clicks', () => {
  const { win, doc } = createMockWindow();
  const host = doc.createElement('div');
  host._rect = { width: 120, height: 34, left: 500, top: 10, right: 620, bottom: 44 };
  const toolbar = doc.createElement('div');
  const btn = doc.createElement('button');
  toolbar.appendChild(btn);
  host.appendChild(toolbar);
  doc.body.appendChild(host);

  let clicks = 0;
  let dragStarts = 0;
  btn.addEventListener('click', () => {
    clicks += 1;
  });

  const ctrl = drag.attachDraggable({
    target: host,
    handle: toolbar,
    win,
    getBounds: () => ({ width: 640, height: 360, left: 0, top: 0 }),
    onDragStart: () => {
      dragStarts += 1;
    }
  });

  // Move only 2px horizontally and 2px vertically (distance ~2.83px < 4px)
  btn.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 520, clientY: 20 });
  btn.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 522, clientY: 22 });
  btn.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 522, clientY: 22 });
  btn.click();

  assert.equal(dragStarts, 0, 'sub-threshold movement must not start a drag');
  assert.equal(clicks, 1, 'button click must fire normally when movement is below threshold');
  assert.equal(toolbar._captureCalls.length, 0, 'ancestor handle must not steal pointer capture from pressed button');
  assert.equal(btn.hasPointerCapture(1), false, 'pointer capture on pressed button must be released after pointerup');

  ctrl.destroy();
});

test('attachDraggable drags with pointer capture, clamps within container bounds, and suppresses post-drag click', () => {
  const { win, doc } = createMockWindow();
  const host = doc.createElement('div');
  host._rect = { width: 120, height: 34, left: 500, top: 10, right: 620, bottom: 44 };
  const toolbar = doc.createElement('div');
  const btn = doc.createElement('button');
  toolbar.appendChild(btn);
  host.appendChild(toolbar);
  doc.body.appendChild(host);

  let clicks = 0;
  let endPayload = null;
  btn.addEventListener('click', () => {
    clicks += 1;
  });

  const ctrl = drag.attachDraggable({
    target: host,
    handle: toolbar,
    win,
    getBounds: () => ({ width: 640, height: 360, left: 0, top: 0 }),
    onDragEnd: (pos) => {
      endPayload = pos;
    }
  });

  // Drag from (520, 20) by (-200, +150) -> expected (300, 160)
  btn.dispatchEvent({ type: 'pointerdown', pointerId: 7, button: 0, clientX: 520, clientY: 20 });
  btn.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 320, clientY: 170 });

  assert.equal(ctrl.isDragging(), true);
  assert.equal(host.getAttribute('data-dragging'), 'true');
  assert.equal(host.style.left, '300px');
  assert.equal(host.style.top, '160px');
  assert.equal(host.style.right, 'auto');
  assert.equal(btn.hasPointerCapture(7), true);

  // Drag far beyond bottom-right edge -> clamped to (640 - 120 - 8 = 512, 360 - 34 - 8 = 318)
  btn.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 2000, clientY: 2000 });
  assert.equal(host.style.left, '512px');
  assert.equal(host.style.top, '318px');

  // Drag far past top-left edge -> clamped to (8, 8)
  btn.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: -500, clientY: -500 });
  assert.equal(host.style.left, '8px');
  assert.equal(host.style.top, '8px');

  btn.dispatchEvent({ type: 'pointerup', pointerId: 7, clientX: -500, clientY: -500 });
  assert.equal(ctrl.isDragging(), false);
  assert.equal(host.getAttribute('data-dragging'), null);
  assert.equal(btn.hasPointerCapture(7), false);
  assert.deepEqual(endPayload, { x: 8, y: 8, relX: 0, relY: 0 });

  // Synthetic click immediately following pointerup must be suppressed
  btn.click();
  assert.equal(clicks, 0, 'click after drag must be suppressed so Pop Out is not accidentally triggered');

  // Subsequent normal click works again
  btn.click();
  assert.equal(clicks, 1);

  ctrl.destroy();
});

test('attachDraggable ignores pointerdown on select elements and reclamps on window resize', () => {
  const { win, doc } = createMockWindow();
  const bar = doc.createElement('aside');
  bar._rect = { width: 200, height: 34, left: 700, top: 10, right: 900, bottom: 44 };
  const select = doc.createElement('select');
  bar.appendChild(select);
  doc.body.appendChild(bar);

  let bounds = { width: 960, height: 600, left: 0, top: 0 };
  const ctrl = drag.attachDraggable({
    target: bar,
    handle: bar,
    win,
    getBounds: () => bounds,
    ignoreSelector: 'select, option'
  });

  // Pointerdown on <select> must not initiate drag
  select.dispatchEvent({ type: 'pointerdown', pointerId: 2, button: 0, clientX: 750, clientY: 20 });
  select.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 500, clientY: 200 });
  assert.equal(ctrl.isDragging(), false);
  assert.equal(bar.style.left, undefined);

  // Set position near right edge, then shrink viewport and fire resize -> reclamps
  ctrl.setPosition(740, 500);
  assert.equal(bar.style.left, '740px');
  assert.equal(bar.style.top, '500px');

  bounds = { width: 500, height: 300, left: 0, top: 0 };
  win.dispatchEvent({ type: 'resize' });
  assert.equal(bar.style.left, '292px'); // 500 - 200 - 8
  assert.equal(bar.style.top, '258px'); // 300 - 34 - 8

  ctrl.destroy();
});

test('attachDraggable cancels tracking when pointermove arrives with buttons === 0 or window blurs, and dispatches move once', () => {
  const { win, doc } = createMockWindow();
  const host = doc.createElement('div');
  host._rect = { width: 120, height: 34, left: 500, top: 10, right: 620, bottom: 44 };
  const toolbar = doc.createElement('div');
  const handle = doc.createElement('span');
  toolbar.appendChild(handle);
  host.appendChild(toolbar);
  doc.body.appendChild(host);

  let dragStarts = 0;
  let dragMoves = 0;
  let dragEnds = 0;

  const ctrl = drag.attachDraggable({
    target: host,
    handle: toolbar,
    win,
    getBounds: () => ({ width: 640, height: 360, left: 0, top: 0 }),
    onDragStart: () => {
      dragStarts += 1;
    },
    onDragMove: () => {
      dragMoves += 1;
    },
    onDragEnd: () => {
      dragEnds += 1;
    }
  });

  handle.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, buttons: 1, clientX: 520, clientY: 20 });
  assert.equal(handle.hasPointerCapture(1), true, 'pressed handle captures pointer immediately on pointerdown');
  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, buttons: 0, clientX: 300, clientY: 180 });
  assert.equal(ctrl.isDragging(), false);
  assert.equal(handle.hasPointerCapture(1), false);
  assert.equal(dragStarts, 0);
  assert.equal(dragMoves, 0);
  assert.equal(host.style.left, undefined);

  handle.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, buttons: 1, clientX: 520, clientY: 20 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, buttons: 1, clientX: 420, clientY: 120 });
  assert.equal(ctrl.isDragging(), true);
  assert.equal(dragStarts, 1);
  assert.equal(dragMoves, 1);
  assert.equal(handle.hasPointerCapture(1), true);

  win.dispatchEvent({ type: 'blur' });
  assert.equal(ctrl.isDragging(), false);
  assert.equal(host.getAttribute('data-dragging'), null);
  assert.equal(handle.hasPointerCapture(1), false);
  assert.equal(dragEnds, 1);

  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, buttons: 1, clientX: 200, clientY: 200 });
  assert.equal(dragMoves, 1);

  ctrl.destroy();
});
