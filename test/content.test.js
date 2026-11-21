'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const constants = require('../src/lib/constants.js');
const urlLib = require('../src/lib/url.js');
const speedLib = require('../src/lib/speed.js');
const playlistLib = require('../src/lib/playlist.js');
const messagingLib = require('../src/lib/messaging.js');
const overlayLib = require('../src/content/overlay.js');
const { initContentScript, isHostedInExtensionPopout } = require('../src/content/content.js');
const { createMockWindow } = require('./helpers/mock-dom.js');
const { createMockChrome } = require('./helpers/mock-chrome.js');

const deps = {
  constants,
  url: urlLib,
  speed: speedLib,
  playlist: playlistLib,
  messaging: messagingLib,
  overlay: overlayLib
};

test('content script attaches floating pill to video, persists speed, toggles captions, pauses, and restores state', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();

  await chromeApi.storage.local.set({ [constants.STORAGE_KEYS.PLAYBACK_RATE]: 1.5 });

  const sent = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return { ok: true, isPopoutChild: false, playbackRate: 1.5, tabNonce: 'nonce-123' };
    }
    return { ok: true };
  };

  const container = doc.createElement('div');
  const video = doc.createElement('video');
  video.setAttribute('src', 'https://cdn.instructuremedia.com/lecture.mp4');
  video.currentTime = 32;
  const track = { kind: 'captions', label: 'English', mode: 'disabled' };
  video.textTracks.addTrack(track);
  container.appendChild(video);
  doc.body.appendChild(container);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  assert.equal(video.playbackRate, 1.5, 'should enforce stored 1.5x speed');
  const host = container.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`);
  assert.ok(host && host.shadowRoot, 'floating pill Shadow DOM should be attached');

  // Toggle captions via pill
  const ccBtn = host.shadowRoot.querySelector('button[data-cvp-action="captions"]');
  assert.equal(ccBtn.hidden, false);
  ccBtn.click();
  assert.equal(track.mode, 'showing');
  assert.equal(ccBtn.getAttribute('aria-pressed'), 'true');

  // Change speed via pill -> persists to storage
  host.shadowRoot.querySelector('button[data-cvp-speed="1.75"]').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(video.playbackRate, 1.75);
  const stored = await chromeApi.storage.local.get(constants.STORAGE_KEYS.PLAYBACK_RATE);
  assert.equal(stored[constants.STORAGE_KEYS.PLAYBACK_RATE], 1.75);

  // PAUSE_ALL pauses video
  video.paused = false;
  ctrl.handleRuntimeMessage({ type: constants.MESSAGE_TYPES.PAUSE_ALL });
  assert.equal(video.paused, true);

  // RESTORE_FROM_POPOUT syncs timestamp and speed for native video src
  ctrl.handleRuntimeMessage({
    type: constants.MESSAGE_TYPES.RESTORE_FROM_POPOUT,
    activeSrc: 'https://cdn.instructuremedia.com/lecture.mp4',
    currentTime: 180.5,
    playbackRate: 2.0
  });
  assert.equal(video.currentTime, 180.5);
  assert.equal(video.playbackRate, 2.0);

  // Clicking Pop Out sends OPEN_POPOUT with timestamp and rate
  host.shadowRoot.querySelector('button[data-cvp-action="popout"]').click();
  await new Promise((r) => setImmediate(r));
  const openMsg = sent.find((m) => m.type === constants.MESSAGE_TYPES.OPEN_POPOUT);
  assert.ok(openMsg);
  assert.equal(openMsg.currentTime, 180.5);
  assert.equal(openMsg.playbackRate, 2.0);

  ctrl.destroy();
});

test('content script inside pop-out child iframe suppresses duplicate pill and seeds initialTime', async () => {
  const { win, doc } = createMockWindow('https://mediaplus.asu.edu/embed/lecture-1');
  win.top = {}; // simulate subframe
  const chromeApi = createMockChrome();

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return {
        ok: true,
        isPopoutChild: true,
        sessionId: 'sess-9',
        playbackRate: 1.75,
        initialTime: 94.2,
        shouldAutoPlay: true
      };
    }
    return { ok: true };
  };

  const wrap = doc.createElement('div');
  const video = doc.createElement('video');
  video.readyState = 1;
  video.duration = 600;
  wrap.appendChild(video);
  doc.body.appendChild(wrap);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  assert.equal(wrap.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`), null, 'must not inject duplicate pill inside pop-out');
  assert.equal(video.playbackRate, 1.75);
  assert.equal(video.currentTime, 94.2);

  ctrl.destroy();
});

test('isHostedInExtensionPopout matches own extension origin and ignores other extensions when extOrigin is known', () => {
  const chromeApi = createMockChrome();
  assert.equal(
    isHostedInExtensionPopout({ location: { ancestorOrigins: ['chrome-extension://mock-extension-id'] } }, chromeApi),
    true
  );
  assert.equal(
    isHostedInExtensionPopout({ location: { ancestorOrigins: ['chrome-extension://other-extension-id'] } }, chromeApi),
    false
  );
  assert.equal(
    isHostedInExtensionPopout({ location: { ancestorOrigins: ['chrome-extension://other-extension-id'] } }, null),
    true
  );
});
