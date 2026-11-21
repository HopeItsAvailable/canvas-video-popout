'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const overlay = require('../src/content/overlay.js');
const zen = require('../src/content/zen.js');
const { createMockWindow } = require('./helpers/mock-dom.js');

test('createFloatingPill renders Shadow DOM toolbar with pop-out, zen, speed presets, steppers, and CC toggle', () => {
  const { doc } = createMockWindow();
  const playerBox = doc.createElement('div');
  doc.body.appendChild(playerBox);

  let popoutClicks = 0;
  let zenClicks = 0;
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
    onZenToggle: () => {
      zenClicks += 1;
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

  // Click Pop Out & Zen Fit
  pill.shadow.querySelector('button[data-cvp-action="popout"]').click();
  pill.shadow.querySelector('button[data-cvp-action="zen"]').click();
  assert.equal(popoutClicks, 1);
  assert.equal(zenClicks, 1);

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

test('createZenController expands target container, marks ancestors, and restores cleanly on Escape', () => {
  const { doc } = createMockWindow();
  const outer = doc.createElement('div');
  const inner = doc.createElement('div');
  const playerWrap = doc.createElement('div');
  inner.appendChild(playerWrap);
  outer.appendChild(inner);
  doc.body.appendChild(outer);

  const states = [];
  const ctrl = zen.createZenController(doc, (active) => states.push(active));

  assert.equal(ctrl.isActive(), false);
  ctrl.enable(playerWrap);
  assert.equal(ctrl.isActive(), true);
  assert.equal(doc.documentElement.classList.contains(zen.ROOT_CLASS), true);
  assert.equal(playerWrap.classList.contains(zen.TARGET_CLASS), true);
  assert.equal(inner.classList.contains(zen.ANCESTOR_CLASS), true);
  assert.equal(outer.classList.contains(zen.ANCESTOR_CLASS), true);
  assert.ok(doc.getElementById(zen.EXIT_BTN_ID));
  assert.ok(doc.getElementById(zen.STYLE_ID));

  // Pressing Escape exits Zen Fit and restores classes
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(ctrl.isActive(), false);
  assert.equal(doc.documentElement.classList.contains(zen.ROOT_CLASS), false);
  assert.equal(playerWrap.classList.contains(zen.TARGET_CLASS), false);
  assert.equal(inner.classList.contains(zen.ANCESTOR_CLASS), false);
  assert.equal(doc.getElementById(zen.EXIT_BTN_ID), null);
  assert.deepEqual(states, [true, false]);

  ctrl.destroy();
  assert.equal(doc.getElementById(zen.STYLE_ID), null);
});
