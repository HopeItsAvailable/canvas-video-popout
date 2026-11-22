'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const constants = require('../src/lib/constants.js');
const urlLib = require('../src/lib/url.js');
const dragLib = require('../src/lib/drag.js');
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

  const status = doc.createElement('p');
  status.id = 'cvp-status';
  doc.body.appendChild(status);

  return { win, doc };
}

test('popout.html omits speed, Back/Next, and CC controls and loads drag.js', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../src/popout/popout.html'), 'utf8');
  for (const forbidden of [
    'cvp-prev-btn',
    'cvp-next-btn',
    'cvp-speed-down',
    'cvp-speed-up',
    'cvp-speed-preset',
    'cvp-speed-badge',
    'cvp-cc-btn',
    'cvp-hover-zone',
    'lib/speed.js'
  ]) {
    assert.equal(html.includes(forbidden), false, `popout.html must not contain ${forbidden}`);
  }
  assert.ok(html.includes('lib/drag.js'), 'popout.html must load drag.js');
  assert.ok(html.includes('cvp-floating-bar'), 'popout.html must include draggable floating bar');
});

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

  ctrl.destroy();
});

test('popout window hides floating bar for single-video sessions, mounts native <video>, and handles missing session', async () => {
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
  assert.equal(floatingBar.hidden, true, 'single-video pop-out should hide floating bar for unobstructed viewport');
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

  // Missing session query param shows empty state
  const emptySetup = buildPopoutDom('chrome-extension://mock-extension-id/src/popout/popout.html');
  const emptyCtrl = initPopout(emptySetup.win, emptySetup.doc, chromeApi, deps);
  await emptyCtrl.ready;
  assert.equal(emptySetup.doc.getElementById('cvp-empty-state').hidden, false);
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
