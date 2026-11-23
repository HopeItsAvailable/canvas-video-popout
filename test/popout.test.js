'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const constants = require('../src/lib/constants.js');
const urlLib = require('../src/lib/url.js');
const dragLib = require('../src/lib/drag.js');
const cropLib = require('../src/lib/crop.js');
const playlistLib = require('../src/lib/playlist.js');
const sessionLib = require('../src/lib/session.js');
const messagingLib = require('../src/lib/messaging.js');
const { initPopout } = require('../src/popout/popout.js');
const { createMockWindow } = require('./helpers/mock-dom.js');
const { createMockChrome } = require('./helpers/mock-chrome.js');

const deps = {
  constants,
  url: urlLib,
  drag: dragLib,
  crop: cropLib,
  playlist: playlistLib,
  session: sessionLib,
  messaging: messagingLib
};

function buildPopoutDom(url) {
  const { win, doc } = createMockWindow(url);

  const floatingBar = doc.createElement('aside');
  floatingBar.id = 'cvp-floating-bar';
  floatingBar.hidden = true;
  floatingBar._rect = { width: 220, height: 34, left: 730, top: 10, right: 950, bottom: 44 };

  const handle = doc.createElement('span');
  handle.className = 'cvp-drag-handle';
  handle.setAttribute('data-cvp-drag-handle', 'true');
  floatingBar.appendChild(handle);

  const selectEl = doc.createElement('select');
  selectEl.id = 'cvp-playlist-select';
  floatingBar.appendChild(selectEl);

  const cropBtn = doc.createElement('button');
  cropBtn.id = 'cvp-crop-btn';
  cropBtn.textContent = 'Crop';
  cropBtn.setAttribute('aria-pressed', 'false');
  floatingBar.appendChild(cropBtn);

  const cropResetBtn = doc.createElement('button');
  cropResetBtn.id = 'cvp-crop-reset-btn';
  cropResetBtn.textContent = 'Reset';
  cropResetBtn.hidden = true;
  floatingBar.appendChild(cropResetBtn);

  doc.body.appendChild(floatingBar);

  const frame = doc.createElement('iframe');
  frame.id = 'cvp-player-frame';
  frame.hidden = true;
  doc.body.appendChild(frame);

  const video = doc.createElement('video');
  video.id = 'cvp-native-video';
  video.hidden = true;
  doc.body.appendChild(video);

  const empty = doc.createElement('section');
  empty.id = 'cvp-empty-state';
  empty.hidden = true;
  const emptyMsg = doc.createElement('p');
  emptyMsg.id = 'cvp-empty-message';
  empty.appendChild(emptyMsg);
  doc.body.appendChild(empty);

  const cropOverlay = doc.createElement('div');
  cropOverlay.id = 'cvp-crop-overlay';
  cropOverlay.hidden = true;
  const cropHint = doc.createElement('div');
  cropHint.id = 'cvp-crop-hint';
  cropOverlay.appendChild(cropHint);
  const cropBox = doc.createElement('div');
  cropBox.id = 'cvp-crop-box';
  cropBox.hidden = true;
  cropOverlay.appendChild(cropBox);
  doc.body.appendChild(cropOverlay);

  const status = doc.createElement('p');
  status.id = 'cvp-status';
  doc.body.appendChild(status);

  return { win, doc };
}

test('popout window loads multi-item iframe playlist, switches via select, and allows dragging floating bar', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=sess-1');
  const chromeApi = createMockChrome();

  const mockSession = sessionLib.createSession({
    sessionId: 'sess-1',
    sourceTabId: 42,
    playlist: [
      { index: 0, title: 'Intro to MapReduce', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' },
      { index: 1, title: 'Map Phase Quiz', src: 'https://app.playposit.com/embed/2', type: 'iframe' },
      { index: 2, title: 'Reduce Phase', src: 'https://mediaplus.asu.edu/embed/3', type: 'iframe' }
    ],
    activeIndex: 0
  });

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(mockSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const frame = doc.getElementById('cvp-player-frame');
  const floatingBar = doc.getElementById('cvp-floating-bar');
  const selectEl = doc.getElementById('cvp-playlist-select');

  assert.equal(frame.hidden, false);
  assert.equal(frame.src, 'https://mediaplus.asu.edu/embed/1');
  assert.equal(floatingBar.hidden, false, 'floating bar should show for multi-item playlists');
  assert.equal(selectEl.hidden, false, 'playlist select should show for multi-item playlists');
  assert.equal(selectEl.options.length, 3);
  assert.equal(selectEl.options[0].textContent, '1/3: Intro to MapReduce');
  assert.equal(selectEl.options[1].textContent, '2/3: Map Phase Quiz');

  // Navigate via dropdown directly to video 3
  selectEl.value = '2';
  selectEl.dispatchEvent({ type: 'change' });
  await new Promise((r) => setImmediate(r));
  assert.equal(frame.src, 'https://mediaplus.asu.edu/embed/3');

  // Drag the floating bar out of the way
  const handle = floatingBar.querySelector('[data-cvp-drag-handle="true"]');
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 740, clientY: 20 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 140, clientY: 420 });
  handle.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 140, clientY: 420 });
  assert.equal(floatingBar.style.left, '130px');
  assert.equal(floatingBar.style.top, '410px');

  // Clicking Crop button must not start a drag
  const cropBtn = doc.getElementById('cvp-crop-btn');
  cropBtn.dispatchEvent({ type: 'pointerdown', pointerId: 2, button: 0, clientX: 150, clientY: 420 });
  cropBtn.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 300, clientY: 300 });
  cropBtn.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 300, clientY: 300 });
  assert.equal(floatingBar.style.left, '130px');
  assert.equal(floatingBar.style.top, '410px');

  ctrl.destroy();
});

test('popout window keeps floating bar visible (hiding playlist select) for single-video sessions, mounts native <video>, and handles missing session', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=native-1');
  const chromeApi = createMockChrome();

  const nativeSession = sessionLib.createSession({
    sessionId: 'native-1',
    playlist: [
      {
        index: 0,
        title: 'Direct MP4',
        src: 'https://cdn.instructuremedia.com/v1.mp4',
        type: 'video',
        tracks: [{ src: 'https://cdn.instructuremedia.com/en.vtt', kind: 'captions', srclang: 'en', label: 'English', default: true }]
      }
    ],
    activeIndex: 0,
    currentTime: 45
  });

  const sentMessages = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sentMessages.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(nativeSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const video = doc.getElementById('cvp-native-video');
  const floatingBar = doc.getElementById('cvp-floating-bar');
  const selectEl = doc.getElementById('cvp-playlist-select');
  assert.equal(floatingBar.hidden, false, 'floating bar should stay visible so Crop is accessible on single-video sessions');
  assert.equal(selectEl.hidden, true, 'playlist select should hide when only one video exists');
  assert.equal(video.hidden, false);
  assert.equal(video.src, 'https://cdn.instructuremedia.com/v1.mp4');
  assert.equal(video.currentTime, 45);
  assert.equal(video.querySelectorAll('track').length, 1);

  // Native playback throttles UPDATE_SESSION on timeupdate and flushes on seeked
  video.paused = false;
  video.currentTime = 62.5;
  video.dispatchEvent({ type: 'timeupdate' });
  video.currentTime = 63.0;
  video.dispatchEvent({ type: 'timeupdate' });

  const timeUpdates = sentMessages.filter((m) => m.type === constants.MESSAGE_TYPES.UPDATE_SESSION);
  assert.equal(timeUpdates.length, 1);
  assert.equal(timeUpdates[0].patch.currentTime, 62.5);
  assert.equal(timeUpdates[0].patch.wasPlaying, true);

  video.currentTime = 120.25;
  video.dispatchEvent({ type: 'seeked' });
  const afterSeek = sentMessages.filter((m) => m.type === constants.MESSAGE_TYPES.UPDATE_SESSION);
  assert.equal(afterSeek.length, 2);
  assert.equal(afterSeek[1].patch.currentTime, 120.25);

  ctrl.destroy();

  // Missing session query param shows empty state and hides floating bar
  const emptySetup = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html');
  const emptyCtrl = initPopout(emptySetup.win, emptySetup.doc, chromeApi, deps);
  await emptyCtrl.ready;
  assert.equal(emptySetup.doc.getElementById('cvp-empty-state').hidden, false);
  assert.equal(emptySetup.doc.getElementById('cvp-floating-bar').hidden, true);
  emptyCtrl.destroy();
});

test('switching native videos before loadedmetadata cancels stale seek and autoplay listener', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=native-switch');
  const chromeApi = createMockChrome();

  const video = doc.getElementById('cvp-native-video');
  video.readyState = 0;
  video.paused = true;
  let playCalls = 0;
  video.play = async () => {
    playCalls += 1;
    video.paused = false;
  };

  const nativeSession = sessionLib.createSession({
    sessionId: 'native-switch',
    playlist: [
      { index: 0, title: 'Part 1', src: 'https://cdn.instructuremedia.com/part1.mp4', type: 'video' },
      { index: 1, title: 'Part 2', src: 'https://cdn.instructuremedia.com/part2.mp4', type: 'video' }
    ],
    activeIndex: 0,
    currentTime: 45,
    wasPlaying: true
  });

  const sentMessages = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sentMessages.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(nativeSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  assert.equal(video.src, 'https://cdn.instructuremedia.com/part1.mp4');
  assert.equal(video.currentTime, 0);

  // Pagehide before initial seek must not overwrite saved currentTime with 0
  win.dispatchEvent({ type: 'pagehide' });
  const preSeekUpdates = sentMessages.filter((m) => m.type === constants.MESSAGE_TYPES.UPDATE_SESSION && m.patch);
  assert.equal(preSeekUpdates.length, 0);

  // Switch to Part 2 before Part 1 finishes loading metadata
  await ctrl.navigateToIndex(1);
  assert.equal(video.src, 'https://cdn.instructuremedia.com/part2.mp4');

  // Part 2 finishes loading metadata: Part 1's seek/autoplay listener must not fire
  video.readyState = 1;
  video.dispatchEvent({ type: 'loadedmetadata' });
  await new Promise((r) => setImmediate(r));

  assert.equal(video.currentTime, 0);
  assert.equal(playCalls, 0);

  ctrl.destroy();
});

test('two-click crop mode zooms iframe to fill viewport, rescales on resize, supports re-crop/cancel, and resets cleanly', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=crop-1');
  const chromeApi = createMockChrome();

  const mockSession = sessionLib.createSession({
    sessionId: 'crop-1',
    playlist: [
      { index: 0, title: 'PlayPosit Lecture', src: 'https://app.playposit.com/embed/1', type: 'iframe' },
      { index: 1, title: 'Second Lecture', src: 'https://app.playposit.com/embed/2', type: 'iframe' }
    ],
    activeIndex: 0
  });

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(mockSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const frame = doc.getElementById('cvp-player-frame');
  const cropBtn = doc.getElementById('cvp-crop-btn');
  const resetBtn = doc.getElementById('cvp-crop-reset-btn');
  const overlay = doc.getElementById('cvp-crop-overlay');
  const hint = doc.getElementById('cvp-crop-hint');
  const box = doc.getElementById('cvp-crop-box');
  const status = doc.getElementById('cvp-status');

  assert.equal(resetBtn.hidden, true);
  assert.equal(overlay.hidden, true);
  assert.equal(ctrl.getCrop(), null);

  // Enter crop mode via button click
  cropBtn.click();
  assert.equal(overlay.hidden, false);
  assert.equal(cropBtn.textContent, 'Cancel');
  assert.equal(cropBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(hint.textContent, 'Click first corner of the video · Esc to cancel');
  assert.equal(box.hidden, true);

  // Click 1 sets anchor and reveals selection box on move
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 160, clientY: 120 });
  assert.equal(overlay.getAttribute('data-has-anchor'), 'true');
  assert.equal(hint.textContent, 'Move to opposite corner and click to crop · Esc to cancel');
  assert.equal(box.hidden, false);

  overlay.dispatchEvent({ type: 'pointermove', clientX: 800, clientY: 480 });
  assert.equal(box.style.left, '160px');
  assert.equal(box.style.top, '120px');
  assert.equal(box.style.width, '640px');
  assert.equal(box.style.height, '360px');

  // Click 2 applies crop (640x360 inside 960x600 -> scale 1.5, offsetX -240, offsetY -150)
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 800, clientY: 480 });
  assert.equal(overlay.hidden, true);
  assert.equal(cropBtn.textContent, 'Crop');
  assert.equal(cropBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(resetBtn.hidden, false);
  assert.equal(frame.style.position, 'absolute');
  assert.equal(frame.style.top, '0');
  assert.equal(frame.style.left, '0');
  assert.equal(frame.style.width, '960px');
  assert.equal(frame.style.height, '600px');
  assert.equal(frame.style.transformOrigin, '0 0');
  assert.equal(frame.style.transform, 'translate(-240px, -150px) scale(1.5)');
  assert.equal(frame.style.clipPath, 'inset(120px 160px 120px 160px)');

  // Resizing window recomputes crop transform smoothly while keeping iframe base layout locked
  win.innerWidth = 1280;
  win.innerHeight = 720;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(frame.style.width, '960px');
  assert.equal(frame.style.height, '600px');
  assert.equal(frame.style.transform, 'translate(-320px, -240px) scale(2)');

  // Clicking Crop while already cropped temporarily uncrops; Esc restores previous crop
  cropBtn.click();
  assert.equal(overlay.hidden, false);
  assert.equal(frame.style.transform, '');
  assert.equal(frame.style.clipPath, '');

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(overlay.hidden, true);
  assert.equal(frame.style.transform, 'translate(-320px, -240px) scale(2)');
  assert.equal(frame.style.clipPath, 'inset(120px 160px 120px 160px)');
  assert.equal(resetBtn.hidden, false);

  // Switching playlist items clears active crop
  await ctrl.navigateToIndex(1);
  assert.equal(ctrl.getCrop(), null);
  assert.equal(resetBtn.hidden, true);
  assert.equal(frame.style.transform, '');
  assert.equal(frame.style.clipPath, '');

  // Keyboard shortcut 'c' starts crop; tiny selection (< 32x32) announces error and keeps overlay open
  win.innerWidth = 960;
  win.innerHeight = 600;
  doc.dispatchEvent({ type: 'keydown', key: 'c' });
  assert.equal(overlay.hidden, false);
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 200, clientY: 200 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 210, clientY: 210 });
  assert.equal(overlay.hidden, false);
  assert.match(status.textContent, /too small/i);
  assert.equal(ctrl.getCrop(), null);

  // Complete a valid crop and reset via 'r' shortcut
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 100, clientY: 100 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 500, clientY: 400 });
  assert.equal(overlay.hidden, true);
  assert.notEqual(ctrl.getCrop(), null);
  assert.equal(resetBtn.hidden, false);

  // Shortcuts inside editable elements (like <select>) are ignored
  const selectEl = doc.getElementById('cvp-playlist-select');
  doc.dispatchEvent({ type: 'keydown', key: 'r', target: selectEl });
  assert.notEqual(ctrl.getCrop(), null, 'shortcut r inside select must be ignored');

  doc.dispatchEvent({ type: 'keydown', key: 'r' });
  assert.equal(ctrl.getCrop(), null);
  assert.equal(resetBtn.hidden, true);
  assert.equal(frame.style.transform, '');
  assert.equal(frame.style.position, '');

  ctrl.destroy();
});

test('crop applies to native <video>, ignores modified or editable keydowns, and cleans up on destroy', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=crop-native');
  const chromeApi = createMockChrome();

  const nativeSession = sessionLib.createSession({
    sessionId: 'crop-native',
    playlist: [
      { index: 0, title: 'Lecture MP4', src: 'https://cdn.instructuremedia.com/v1.mp4', type: 'video' }
    ],
    activeIndex: 0
  });

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(nativeSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const video = doc.getElementById('cvp-native-video');
  const overlay = doc.getElementById('cvp-crop-overlay');
  const resetBtn = doc.getElementById('cvp-crop-reset-btn');

  // Modifier keys and editable inputs must not trigger crop mode
  doc.dispatchEvent({ type: 'keydown', key: 'c', ctrlKey: true });
  assert.equal(overlay.hidden, true);
  const inputEl = doc.createElement('input');
  doc.dispatchEvent({ type: 'keydown', key: 'c', target: inputEl });
  assert.equal(overlay.hidden, true);
  const editableDiv = doc.createElement('div');
  editableDiv.setAttribute('contenteditable', 'true');
  doc.dispatchEvent({ type: 'keydown', key: 'c', target: editableDiv });
  assert.equal(overlay.hidden, true);

  // Uppercase C toggles crop mode on and off
  doc.dispatchEvent({ type: 'keydown', key: 'C' });
  assert.equal(overlay.hidden, false);
  doc.dispatchEvent({ type: 'keydown', key: 'C' });
  assert.equal(overlay.hidden, true);

  // Crop native <video> and verify maxWidth/maxHeight unlock and transform
  doc.dispatchEvent({ type: 'keydown', key: 'c' });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 80, clientY: 60 });
  overlay.dispatchEvent({ type: 'mousemove', clientX: 880, clientY: 540 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 880, clientY: 540 });

  assert.equal(video.style.width, '960px');
  assert.equal(video.style.height, '600px');
  assert.equal(video.style.maxWidth, 'none');
  assert.equal(video.style.maxHeight, 'none');
  assert.equal(video.style.clipPath, 'inset(60px 80px 60px 80px)');
  assert.equal(resetBtn.hidden, false);

  // Clicking Reset button restores styles
  resetBtn.click();
  assert.equal(ctrl.getCrop(), null);
  assert.equal(video.style.transform, '');
  assert.equal(video.style.maxWidth, '');
  assert.equal(resetBtn.hidden, true);

  // Re-apply crop and verify destroy() cleans up styles and resize listener
  doc.dispatchEvent({ type: 'keydown', key: 'c' });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 80, clientY: 60 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 880, clientY: 540 });
  assert.notEqual(video.style.transform, '');

  ctrl.destroy();
  assert.equal(video.style.transform, '');
  assert.equal(video.style.clipPath, '');

  // Post-destroy resize must not reapply styles
  win.innerWidth = 800;
  win.innerHeight = 500;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(video.style.transform, '');
});

test('V2 crop shrinks pop-out window tightly to cropped region and restores pre-crop bounds on Reset and playlist switch', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=crop-v2');
  const chromeApi = createMockChrome();
  chromeApi._currentWindow = { id: 201, width: 976, height: 638, left: 120, top: 80 };

  const mockSession = sessionLib.createSession({
    sessionId: 'crop-v2',
    playlist: [
      { index: 0, title: 'PlayPosit Lecture 1', src: 'https://app.playposit.com/embed/1', type: 'iframe' },
      { index: 1, title: 'PlayPosit Lecture 2', src: 'https://app.playposit.com/embed/2', type: 'iframe' }
    ],
    activeIndex: 0
  });

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(mockSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const cropBtn = doc.getElementById('cvp-crop-btn');
  const resetBtn = doc.getElementById('cvp-crop-reset-btn');
  const overlay = doc.getElementById('cvp-crop-overlay');

  // Apply crop of 640x360 at (160, 100) inside 960x600 viewport -> chrome frame is 16x38 -> 656x398 at (280, 180)
  cropBtn.click();
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 160, clientY: 100 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 800, clientY: 460 });
  await new Promise((r) => setImmediate(r));

  assert.equal(chromeApi._calls.windowsUpdate.length, 1);
  assert.deepEqual(chromeApi._calls.windowsUpdate[0], {
    windowId: 201,
    updateInfo: { width: 656, height: 398, left: 280, top: 180 }
  });
  assert.equal(chromeApi._currentWindow.width, 656);
  assert.equal(chromeApi._currentWindow.height, 398);

  // Clicking Reset restores original pre-crop bounds and clears them
  resetBtn.click();
  await new Promise((r) => setImmediate(r));

  assert.equal(chromeApi._calls.windowsUpdate.length, 2);
  assert.deepEqual(chromeApi._calls.windowsUpdate[1], {
    windowId: 201,
    updateInfo: { width: 976, height: 638, left: 120, top: 80 }
  });
  assert.equal(chromeApi._currentWindow.width, 976);
  assert.equal(chromeApi._currentWindow.height, 638);

  // Second Reset / 'r' does not trigger an extra windows.update
  doc.dispatchEvent({ type: 'keydown', key: 'r' });
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 2);

  // Apply a small crop (200x150) -> enforces MIN_POPOUT_WIDTH/HEIGHT, then switching playlist items restores pre-crop bounds
  doc.dispatchEvent({ type: 'keydown', key: 'c' });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 50, clientY: 40 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 250, clientY: 190 });
  await new Promise((r) => setImmediate(r));

  assert.equal(chromeApi._calls.windowsUpdate.length, 3);
  assert.deepEqual(chromeApi._calls.windowsUpdate[2], {
    windowId: 201,
    updateInfo: { width: 420, height: 280, left: 170, top: 120 }
  });

  await ctrl.navigateToIndex(1);
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 4);
  assert.deepEqual(chromeApi._calls.windowsUpdate[3], {
    windowId: 201,
    updateInfo: { width: 976, height: 638, left: 120, top: 80 }
  });

  // Re-cropping while cropped restores full window temporarily; cancelling re-shrinks back
  cropBtn.click();
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 160, clientY: 100 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 800, clientY: 460 });
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 5);

  cropBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 6);
  assert.deepEqual(chromeApi._calls.windowsUpdate[5].updateInfo, {
    width: 976,
    height: 638,
    left: 120,
    top: 80
  });

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 7);
  assert.deepEqual(chromeApi._calls.windowsUpdate[6].updateInfo, {
    width: 656,
    height: 398,
    left: 280,
    top: 180
  });

  // Pressing 'R' restores original pre-crop bounds
  doc.dispatchEvent({ type: 'keydown', key: 'R' });
  await new Promise((r) => setImmediate(r));
  assert.equal(chromeApi._calls.windowsUpdate.length, 8);
  assert.deepEqual(chromeApi._calls.windowsUpdate[7].updateInfo, {
    width: 976,
    height: 638,
    left: 120,
    top: 80
  });

  ctrl.destroy();
});

test('V2 crop degrades cleanly when chrome.windows.getCurrent is unavailable', async () => {
  const { win, doc } = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html?session=crop-v2-nowin');
  const chromeApi = createMockChrome();
  delete chromeApi.windows.getCurrent;

  const mockSession = sessionLib.createSession({
    sessionId: 'crop-v2-nowin',
    playlist: [{ index: 0, title: 'Solo Video', src: 'https://app.playposit.com/embed/1', type: 'iframe' }],
    activeIndex: 0
  });

  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(mockSession) };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const overlay = doc.getElementById('cvp-crop-overlay');
  const frame = doc.getElementById('cvp-player-frame');

  doc.dispatchEvent({ type: 'keydown', key: 'c' });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 160, clientY: 120 });
  overlay.dispatchEvent({ type: 'click', button: 0, clientX: 800, clientY: 480 });
  await new Promise((r) => setImmediate(r));

  assert.equal(frame.style.transform, 'translate(-240px, -150px) scale(1.5)');
  assert.equal(chromeApi._calls.windowsUpdate.length, 0);

  doc.dispatchEvent({ type: 'keydown', key: 'r' });
  await new Promise((r) => setImmediate(r));
  assert.equal(frame.style.transform, '');
  assert.equal(chromeApi._calls.windowsUpdate.length, 0);

  ctrl.destroy();
});
