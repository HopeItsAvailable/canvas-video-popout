'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const overlay = require('../src/content/overlay.js');
const { createMockWindow } = require('./helpers/mock-dom.js');

test('createFloatingPill renders Shadow DOM toolbar with pop-out, speed presets, steppers, and CC toggle', () => {
  const { doc } = createMockWindow();
  const playerBox = doc.createElement('div');
  doc.body.appendChild(playerBox);

  let popoutClicks = 0;
  const speedChanges = [];
  let captionsOn = false;

  const pill = overlay.createFloatingPill({
    container: playerBox,
    doc,
    initialRate: 1.25,
    hasCaptions: true,
    captionsEnabled: false,
    onPopout: () => {
      popoutClicks += 1;
    },
    onSpeedChange: (rate) => {
      speedChanges.push(rate);
    },
    onCaptionsToggle: () => {
      captionsOn = !captionsOn;
      return captionsOn;
    }
  });

  assert.ok(pill.host.shadowRoot, 'floating pill must render inside Shadow DOM');
  assert.equal(pill.toolbar.getAttribute('role'), 'toolbar');
  assert.equal(pill.toolbar.getAttribute('focusgroup'), 'toolbar wrap');

  const btn125 = pill.shadow.querySelector('button[data-cvp-speed="1.25"]');
  assert.equal(btn125.getAttribute('aria-pressed'), 'true');

  // Click Pop Out
  pill.shadow.querySelector('button[data-cvp-action="popout"]').click();
  assert.equal(popoutClicks, 1);
  assert.equal(pill.shadow.querySelector('button[data-cvp-action="zen"]'), null);

  // Click +0.25 -> 1.5x, then preset 2x, then +0.25 -> 2.25x (shows custom badge)
  pill.shadow.querySelector('button[data-cvp-action="speed-up"]').click();
  assert.equal(speedChanges[0], 1.5);
  assert.equal(pill.shadow.querySelector('button[data-cvp-speed="1.5"]').getAttribute('aria-pressed'), 'true');

  pill.shadow.querySelector('button[data-cvp-speed="2"]').click();
  assert.equal(speedChanges[1], 2);

  pill.shadow.querySelector('button[data-cvp-action="speed-up"]').click();
  assert.equal(speedChanges[2], 2.25);
  const badge = pill.shadow.querySelector('.cvp-badge');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '2.25x');

  // Toggle captions
  const ccBtn = pill.shadow.querySelector('button[data-cvp-action="captions"]');
  assert.equal(ccBtn.hidden, false);
  assert.equal(ccBtn.getAttribute('aria-pressed'), 'false');
  ccBtn.click();
  assert.equal(ccBtn.getAttribute('aria-pressed'), 'true');

  // Hide captions when tracks are unavailable
  pill.updateCaptionsUI(false, false);
  assert.equal(ccBtn.hidden, true);

  // Clean destroy removes host from container
  pill.destroy();
  assert.equal(playerBox.contains(pill.host), false);
});
