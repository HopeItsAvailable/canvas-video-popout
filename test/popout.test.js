'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const constants = require('../src/lib/constants.js');
const urlLib = require('../src/lib/url.js');
const speedLib = require('../src/lib/speed.js');
const playlistLib = require('../src/lib/playlist.js');
const sessionLib = require('../src/lib/session.js');
const messagingLib = require('../src/lib/messaging.js');
const { initPopout } = require('../src/popout/popout.js');
const { createMockWindow } = require('./helpers/mock-dom.js');
const { createMockChrome } = require('./helpers/mock-chrome.js');

const deps = {
  constants,
  url: urlLib,
  speed: speedLib,
  playlist: playlistLib,
  session: sessionLib,
  messaging: messagingLib
};

function buildPopoutDom(url) {
  const { win, doc } = createMockWindow(url);

  const hoverZone = doc.createElement('div');
  hoverZone.id = 'cvp-hover-zone';
  doc.body.appendChild(hoverZone);

  const topbar = doc.createElement('header');
  topbar.id = 'cvp-topbar';
  const toolbar = doc.createElement('div');
  toolbar.id = 'cvp-toolbar';
  toolbar.setAttribute('role', 'toolbar');

  const prevBtn = doc.createElement('button');
  prevBtn.id = 'cvp-prev-btn';
  const selectEl = doc.createElement('select');
  selectEl.id = 'cvp-playlist-select';
  const nextBtn = doc.createElement('button');
  nextBtn.id = 'cvp-next-btn';

  const speedDown = doc.createElement('button');
  speedDown.id = 'cvp-speed-down';
  const speedUp = doc.createElement('button');
  speedUp.id = 'cvp-speed-up';
  const speedBadge = doc.createElement('span');
  speedBadge.id = 'cvp-speed-badge';
  speedBadge.hidden = true;

  toolbar.appendChild(prevBtn);
  toolbar.appendChild(selectEl);
  toolbar.appendChild(nextBtn);
  toolbar.appendChild(speedDown);

  for (const rate of [1, 1.25, 1.5, 1.75, 2]) {
    const b = doc.createElement('button');
    b.className = 'cvp-btn cvp-speed-preset';
    b.setAttribute('data-speed', String(rate));
    b.setAttribute('aria-pressed', 'false');
    toolbar.appendChild(b);
  }

  toolbar.appendChild(speedBadge);
  toolbar.appendChild(speedUp);

  const ccBtn = doc.createElement('button');
  ccBtn.id = 'cvp-cc-btn';
  toolbar.appendChild(ccBtn);

  topbar.appendChild(toolbar);
  doc.body.appendChild(topbar);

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

test('popout window loads iframe playlist, navigates Back/Next/Select, and broadcasts live speed & captions', async () => {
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
    activeIndex: 0,
    playbackRate: 1.5,
    hasCaptions: true,
    captionsEnabled: false
  });

  const sentMessages = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sentMessages.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_SESSION) {
      return { ok: true, session: structuredClone(mockSession) };
    }
    if (msg.type === constants.MESSAGE_TYPES.TOGGLE_CAPTIONS) {
      return { ok: true, hasCaptions: true, captionsEnabled: true };
    }
    return { ok: true };
  };

  const ctrl = initPopout(win, doc, chromeApi, deps);
  await ctrl.ready;

  const frame = doc.getElementById('cvp-player-frame');
  const selectEl = doc.getElementById('cvp-playlist-select');
  const prevBtn = doc.getElementById('cvp-prev-btn');
  const nextBtn = doc.getElementById('cvp-next-btn');

  assert.equal(frame.hidden, false);
  assert.equal(frame.src, 'https://mediaplus.asu.edu/embed/1');
  assert.equal(selectEl.options.length, 3);
  assert.equal(selectEl.options[0].textContent, '1/3: Intro to MapReduce');
  assert.equal(selectEl.options[1].textContent, '2/3: Map Phase Quiz');
  assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
  assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');
  assert.equal(doc.querySelector('[data-speed="1.5"]').getAttribute('aria-pressed'), 'true');

  // Navigate Next -> interactive PlayPosit quiz iframe
  nextBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(frame.src, 'https://app.playposit.com/embed/2');
  assert.equal(selectEl.value, '1');
  assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');

  // Navigate via dropdown directly to video 3
  selectEl.value = '2';
  selectEl.dispatchEvent({ type: 'change' });
  await new Promise((r) => setImmediate(r));
  assert.equal(frame.src, 'https://mediaplus.asu.edu/embed/3');
  assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');

  // Navigate Back -> video 2
  prevBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(frame.src, 'https://app.playposit.com/embed/2');

  // Speed preset 2x + step up (+0.25 -> 2.25x)
  doc.querySelector('[data-speed="2"]').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getRate(), 2);

  doc.getElementById('cvp-speed-up').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(ctrl.getRate(), 2.25);
  assert.equal(doc.getElementById('cvp-speed-badge').hidden, false);
  assert.equal(doc.getElementById('cvp-speed-badge').textContent, '2.25x');

  const speedBroadcasts = sentMessages.filter((m) => m.type === constants.MESSAGE_TYPES.BROADCAST_SPEED_TO_TAB);
  assert.equal(speedBroadcasts.length, 2);
  assert.equal(speedBroadcasts[1].playbackRate, 2.25);

  // Caption toggle forwards to hosted iframe
  doc.getElementById('cvp-cc-btn').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(doc.getElementById('cvp-cc-btn').getAttribute('aria-pressed'), 'true');

  ctrl.destroy();
});

test('popout window mounts native <video> with caption <track> and handles missing session cleanly', async () => {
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
    currentTime: 45,
    playbackRate: 1.75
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
  assert.equal(video.hidden, false);
  assert.equal(video.src, 'https://cdn.instructuremedia.com/v1.mp4');
  assert.equal(video.playbackRate, 1.75);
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
    wasPlaying: true,
    playbackRate: 1.5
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
