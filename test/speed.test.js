'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const speed = require('../src/lib/speed.js');
const { MockElement } = require('./helpers/mock-dom.js');

test('clampSpeed and stepSpeed respect 0.5x–3.0x range and 0.25x steps', () => {
  assert.equal(speed.clampSpeed(1.5), 1.5);
  assert.equal(speed.clampSpeed(0.1), 0.5);
  assert.equal(speed.clampSpeed(4.5), 3.0);
  assert.equal(speed.clampSpeed(NaN), 1.0);
  assert.equal(speed.clampSpeed(-2), 1.0);

  assert.equal(speed.stepSpeed(1.0, 0.25), 1.25);
  assert.equal(speed.stepSpeed(1.25, 0.25), 1.5);
  assert.equal(speed.stepSpeed(0.5, -0.25), 0.5);
  assert.equal(speed.stepSpeed(3.0, 0.25), 3.0);
  assert.equal(speed.stepSpeed(2.0, -0.25), 1.75);
});

test('formatSpeed and isPresetSpeed format cleanly', () => {
  assert.equal(speed.formatSpeed(1), '1x');
  assert.equal(speed.formatSpeed(1.25), '1.25x');
  assert.equal(speed.formatSpeed(1.5), '1.5x');
  assert.equal(speed.formatSpeed(1.75), '1.75x');
  assert.equal(speed.formatSpeed(2), '2x');
  assert.equal(speed.formatSpeed(2.5), '2.5x');

  assert.equal(speed.isPresetSpeed(1.5), true);
  assert.equal(speed.isPresetSpeed(1.75), true);
  assert.equal(speed.isPresetSpeed(0.75), false);
  assert.equal(speed.isPresetSpeed(2.25), false);
});

test('createSpeedController enforces preferred rate across loadedmetadata, play, and player resets', () => {
  const video = new MockElement('VIDEO');
  const persisted = [];
  const applied = [];

  const ctrl = speed.createSpeedController({
    video,
    initialRate: 1.5,
    onRatePersist: (r) => persisted.push(r),
    onRateApplied: (r) => applied.push(r)
  });

  assert.equal(video.playbackRate, 1.5);
  assert.equal(video.defaultPlaybackRate, 1.5);
  assert.equal(persisted.length, 0);

  // Simulate player resetting playbackRate to 1.0 on new video load / quiz resume
  video.playbackRate = 1.0;
  assert.equal(video.playbackRate, 1.5, 'ratechange reset should be overridden back to 1.5x');
  assert.equal(persisted.length, 0, 'player reset should not overwrite persisted rate');

  // Simulate loadedmetadata / play with mutated internal rate
  video._playbackRate = 1.0;
  video.dispatchEvent({ type: 'loadedmetadata' });
  assert.equal(video.playbackRate, 1.5);

  video._playbackRate = 1.0;
  video.dispatchEvent({ type: 'play' });
  assert.equal(video.playbackRate, 1.5);

  // Manual user change via pill updates storage and preferred rate
  ctrl.setUserSpeed(1.75);
  assert.equal(video.playbackRate, 1.75);
  assert.equal(ctrl.getPreferredRate(), 1.75);
  assert.deepEqual(persisted, [1.75]);

  // External sync updates video without re-persisting
  ctrl.syncExternalSpeed(2.0);
  assert.equal(video.playbackRate, 2.0);
  assert.deepEqual(persisted, [1.75]);

  // Destroy removes listeners
  ctrl.destroy();
  video._playbackRate = 1.0;
  video.dispatchEvent({ type: 'play' });
  assert.equal(video.playbackRate, 1.0);
});
