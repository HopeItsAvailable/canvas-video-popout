'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const overlay = require('../src/content/overlay.js');
const { createMockWindow } = require('./helpers/mock-dom.js');

test('createFloatingPill renders compact Shadow DOM pill with drag handle and Pop Out button only', () => {
  const { win, doc } = createMockWindow();
  const playerBox = doc.createElement('div');
  playerBox._rect = { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 };
  doc.body.appendChild(playerBox);

  let popoutClicks = 0;
  let savedPos = null;

  const pill = overlay.createFloatingPill({
    container: playerBox,
    doc,
    win,
    onPopout: () => {
      popoutClicks += 1;
    },
    onPositionChange: (pos) => {
      savedPos = pos;
    }
  });

  assert.ok(pill.host.shadowRoot, 'floating pill must render inside Shadow DOM');
  assert.equal(pill.toolbar.getAttribute('role'), 'toolbar');
  assert.ok(pill.shadow.querySelector('[data-cvp-drag-handle="true"]'), 'drag handle should be rendered');

  // Verify speed controls and CC toggle are completely absent
  assert.equal(pill.shadow.querySelector('button[data-cvp-speed]'), null);
  assert.equal(pill.shadow.querySelector('button[data-cvp-action="speed-up"]'), null);
  assert.equal(pill.shadow.querySelector('button[data-cvp-action="speed-down"]'), null);
  assert.equal(pill.shadow.querySelector('button[data-cvp-action="captions"]'), null);
  assert.equal(pill.shadow.querySelector('.cvp-badge'), null);
  assert.equal(pill.shadow.querySelectorAll('button').length, 1, 'only Pop Out button should exist');

  // Clicking Pop Out fires onPopout
  const popoutBtn = pill.shadow.querySelector('button[data-cvp-action="popout"]');
  popoutBtn.click();
  assert.equal(popoutClicks, 1);

  // Dragging the pill repositions host within bounds and does not trigger Pop Out
  pill.host._rect = { width: 110, height: 32, left: 520, top: 10, right: 630, bottom: 42 };
  pill.dragHandle.dispatchEvent({ type: 'pointerdown', pointerId: 3, button: 0, clientX: 525, clientY: 20 });
  pill.dragHandle.dispatchEvent({ type: 'pointermove', pointerId: 3, clientX: 325, clientY: 120 });
  pill.dragHandle.dispatchEvent({ type: 'pointerup', pointerId: 3, clientX: 325, clientY: 120 });
  popoutBtn.click();

  assert.equal(pill.host.style.left, '320px');
  assert.equal(pill.host.style.top, '110px');
  assert.ok(savedPos && savedPos.x === 320 && savedPos.y === 110);
  assert.equal(popoutClicks, 1, 'dragging must suppress accidental Pop Out click');

  // Clean destroy removes host from container
  pill.destroy();
  assert.equal(playerBox.contains(pill.host), false);
});

test('createFloatingPill applies saved initialPosition on mount', () => {
  const { win, doc } = createMockWindow();
  const playerBox = doc.createElement('div');
  playerBox._rect = { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 };
  doc.body.appendChild(playerBox);

  const pill = overlay.createFloatingPill({
    container: playerBox,
    doc,
    win,
    initialPosition: { relX: 0, relY: 1 }
  });

  // With default mock host rect (640x360 -> minX=8, minY=8), relX=0, relY=1 clamps cleanly inside bounds
  assert.equal(pill.host.style.left, '8px');
  assert.equal(pill.host.style.right, 'auto');

  pill.destroy();
});

test('createFloatingPill skips saved relative positioning when non-root container has zero dimensions', () => {
  const { win, doc } = createMockWindow();
  const hiddenBox = doc.createElement('div');
  hiddenBox._rect = { width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
  doc.body.appendChild(hiddenBox);

  const pill = overlay.createFloatingPill({
    container: hiddenBox,
    doc,
    win,
    initialPosition: { relX: 0.75, relY: 0.5 }
  });

  assert.equal(pill.host.style.left, undefined);
  assert.equal(pill.host.style.top, undefined);

  pill.destroy();
});
