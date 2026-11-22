'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const constants = require('../src/lib/constants.js');
const urlLib = require('../src/lib/url.js');
const playlistLib = require('../src/lib/playlist.js');
const messagingLib = require('../src/lib/messaging.js');
const overlayLib = require('../src/content/overlay.js');
const { initContentScript, isHostedInExtensionPopout } = require('../src/content/content.js');
const { createMockWindow } = require('./helpers/mock-dom.js');
const { createMockChrome } = require('./helpers/mock-chrome.js');

const deps = {
  constants,
  url: urlLib,
  playlist: playlistLib,
  messaging: messagingLib,
  overlay: overlayLib
};

test('content script attaches draggable floating pill, persists dragged position, pauses, and restores timestamp', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();

  const sent = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return { ok: true, isPopoutChild: false, tabNonce: 'nonce-123' };
    }
    return { ok: true };
  };

  const container = doc.createElement('div');
  container._rect = { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 };
  const video = doc.createElement('video');
  video.setAttribute('src', 'https://cdn.instructuremedia.com/lecture.mp4');
  video.currentTime = 32;
  container.appendChild(video);
  doc.body.appendChild(container);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  const host = container.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`);
  assert.ok(host && host.shadowRoot, 'floating pill Shadow DOM should be attached');
  assert.equal(host.shadowRoot.querySelector('button[data-cvp-speed]'), null, 'speed controls must be removed');
  assert.equal(host.shadowRoot.querySelector('button[data-cvp-action="captions"]'), null, 'CC toggle must be removed');

  // Dragging the pill persists relative position to chrome.storage.local
  host._rect = { width: 110, height: 32, left: 520, top: 10, right: 630, bottom: 42 };
  const handle = host.shadowRoot.querySelector('[data-cvp-drag-handle="true"]');
  handle.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 525, clientY: 20 });
  handle.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 125, clientY: 220 });
  handle.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 125, clientY: 220 });
  await new Promise((r) => setImmediate(r));

  const stored = await chromeApi.storage.local.get(constants.STORAGE_KEYS.PILL_POSITION);
  assert.ok(stored[constants.STORAGE_KEYS.PILL_POSITION], 'dragged pill position should be persisted');
  assert.ok(stored[constants.STORAGE_KEYS.PILL_POSITION].relX >= 0 && stored[constants.STORAGE_KEYS.PILL_POSITION].relX <= 1);

  // PAUSE_ALL pauses video
  video.paused = false;
  ctrl.handleRuntimeMessage({ type: constants.MESSAGE_TYPES.PAUSE_ALL });
  assert.equal(video.paused, true);

  // RESTORE_FROM_POPOUT syncs timestamp for native video src
  ctrl.handleRuntimeMessage({
    type: constants.MESSAGE_TYPES.RESTORE_FROM_POPOUT,
    activeSrc: 'https://cdn.instructuremedia.com/lecture.mp4',
    currentTime: 180.5
  });
  assert.equal(video.currentTime, 180.5);

  // Wait for post-drag click suppression window to expire, then click Pop Out
  await new Promise((r) => setTimeout(r, 140));
  host.shadowRoot.querySelector('button[data-cvp-action="popout"]').click();
  await new Promise((r) => setImmediate(r));
  const openMsg = sent.find((m) => m.type === constants.MESSAGE_TYPES.OPEN_POPOUT);
  assert.ok(openMsg);
  assert.equal(openMsg.currentTime, 180.5);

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

test('hidden video inside an inactive tab keeps floating pill in its wrapper instead of escaping to a visible ancestor', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();
  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return { ok: true, isPopoutChild: false, tabNonce: 'nonce-hidden' };
    }
    return { ok: true };
  };

  const tabsContainer = doc.createElement('div');
  tabsContainer.getBoundingClientRect = () => ({ width: 800, height: 500 });
  const hiddenPanel = doc.createElement('div');
  hiddenPanel.getBoundingClientRect = () => ({ width: 0, height: 0 });
  const playerWrap = doc.createElement('div');
  playerWrap.getBoundingClientRect = () => ({ width: 0, height: 0 });
  const video = doc.createElement('video');
  video.setAttribute('src', 'https://canvas.asu.edu/media/lecture3.webm');
  video.getBoundingClientRect = () => ({ width: 0, height: 0 });

  playerWrap.appendChild(video);
  hiddenPanel.appendChild(playerWrap);
  tabsContainer.appendChild(hiddenPanel);
  doc.body.appendChild(tabsContainer);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  assert.ok(
    playerWrap.children.some((c) => c.hasAttribute && c.hasAttribute(overlayLib.OVERLAY_HOST_ATTR)),
    'pill should remain inside the hidden video wrapper'
  );
  assert.equal(
    tabsContainer.children.some((c) => c.hasAttribute && c.hasAttribute(overlayLib.OVERLAY_HOST_ATTR)),
    false,
    'pill must not escape onto the visible tabs container'
  );

  ctrl.destroy();
});

test('nested child iframe SUBFRAME_READY hides outer LTI iframe fallback pill via window.parent ancestry', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();
  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return { ok: true, isPopoutChild: false, tabNonce: 'nonce-nested' };
    }
    return { ok: true };
  };

  const wrap = doc.createElement('div');
  const iframe = doc.createElement('iframe');
  iframe.setAttribute('src', 'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fembed%2F1');
  const outerLtiWin = { parent: win };
  const innerKalturaWin = { parent: outerLtiWin };
  iframe.contentWindow = outerLtiWin;
  wrap.appendChild(iframe);
  doc.body.appendChild(wrap);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  const host = wrap.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`);
  assert.ok(host && host.shadowRoot, 'outer LTI iframe should receive fallback pill initially');
  const pill = host.shadowRoot.querySelector('.cvp-pill');
  assert.notEqual(pill.getAttribute('data-hidden'), 'true');

  win.dispatchEvent({
    type: 'message',
    source: innerKalturaWin,
    data: {
      channel: constants.POST_MESSAGE_CHANNEL,
      nonce: 'nonce-nested',
      type: 'SUBFRAME_READY',
      href: 'https://cdnapisec.kaltura.com/p/1234/embed/lecture1'
    }
  });

  assert.equal(pill.getAttribute('data-hidden'), 'true', 'outer LTI fallback pill must hide when nested Kaltura frame is ready');

  ctrl.destroy();
});

test('pop-out child iframe defers POPOUT_PLAYBACK_UPDATE until loadedmetadata applies initialTime', async () => {
  const { win, doc } = createMockWindow('https://mediaplus.asu.edu/embed/lecture-buffered');
  win.top = {};
  const chromeApi = createMockChrome();

  const sent = [];
  chromeApi.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return {
        ok: true,
        isPopoutChild: true,
        sessionId: 'sess-buffered',
        initialTime: 94.2,
        shouldAutoPlay: true
      };
    }
    return { ok: true };
  };

  const wrap = doc.createElement('div');
  const video = doc.createElement('video');
  video.readyState = 0;
  video.currentTime = 0;
  video.duration = 600;
  video.paused = true;
  wrap.appendChild(video);
  doc.body.appendChild(wrap);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  // Before loadedmetadata, no POPOUT_PLAYBACK_UPDATE should be sent with currentTime: 0
  const updatesBeforeMeta = sent.filter((m) => m.type === constants.MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE);
  assert.equal(updatesBeforeMeta.length, 0);

  video.dispatchEvent({ type: 'timeupdate' });
  video.dispatchEvent({ type: 'pause' });
  assert.equal(
    sent.filter((m) => m.type === constants.MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE).length,
    0
  );

  // Once loadedmetadata fires, initialTime is applied before POPOUT_PLAYBACK_UPDATE is sent
  video.readyState = 1;
  video.dispatchEvent({ type: 'loadedmetadata' });
  await new Promise((r) => setImmediate(r));

  assert.equal(video.currentTime, 94.2);
  assert.equal(video.paused, false);
  const updatesAfterMeta = sent.filter((m) => m.type === constants.MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE);
  assert.equal(updatesAfterMeta.length, 1);
  assert.equal(updatesAfterMeta[0].currentTime, 94.2);
  assert.equal(updatesAfterMeta[0].paused, false);

  ctrl.destroy();
});

test('early SUBFRAME_READY and HIDE_IFRAME_PILL arriving before top-frame bootstrap hide outer LTI pill', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();

  let resolveContext;
  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return new Promise((resolve) => {
        resolveContext = resolve;
      });
    }
    return { ok: true };
  };

  const wrap = doc.createElement('div');
  const iframe = doc.createElement('iframe');
  iframe.setAttribute(
    'src',
    'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fcdnapisec.kaltura.com%2Fembed%2Fv1'
  );
  const outerLtiWin = { parent: win };
  const innerKalturaWin = { parent: outerLtiWin };
  iframe.contentWindow = outerLtiWin;
  wrap.appendChild(iframe);
  doc.body.appendChild(wrap);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  await new Promise((r) => setImmediate(r));

  // Child frame posts SUBFRAME_READY before top-frame GET_FRAME_CONTEXT resolves
  win.dispatchEvent({
    type: 'message',
    source: innerKalturaWin,
    data: {
      channel: constants.POST_MESSAGE_CHANNEL,
      nonce: 'nonce-early',
      type: 'SUBFRAME_READY',
      href: 'https://cdnapisec.kaltura.com/embed/v1'
    }
  });

  // Now top-frame bootstrap resolves and scans DOM
  resolveContext({ ok: true, isPopoutChild: false, tabNonce: 'nonce-early' });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  const host = wrap.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`);
  assert.ok(host && host.shadowRoot, 'outer LTI iframe wrapper should exist');
  const pill = host.shadowRoot.querySelector('.cvp-pill');
  assert.equal(pill.getAttribute('data-hidden'), 'true', 'early SUBFRAME_READY must hide fallback pill once attached');

  ctrl.destroy();
});

test('saved pill position loaded during bootstrap applies to pills attached before storage resolves', async () => {
  const { win, doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/lecture');
  const chromeApi = createMockChrome();

  let resolveStorage;
  chromeApi.storage.local.get = () =>
    new Promise((resolve) => {
      resolveStorage = resolve;
    });
  chromeApi.runtime.sendMessage = async (msg) => {
    if (msg.type === constants.MESSAGE_TYPES.GET_FRAME_CONTEXT) {
      return { ok: true, isPopoutChild: false, tabNonce: 'nonce-pos' };
    }
    return { ok: true };
  };

  const container = doc.createElement('div');
  container._rect = { width: 640, height: 360, left: 0, top: 0, right: 640, bottom: 360 };
  const video = doc.createElement('video');
  video.setAttribute('src', 'https://cdn.instructuremedia.com/lecture.mp4');
  container.appendChild(video);
  doc.body.appendChild(container);

  const ctrl = initContentScript(win, doc, chromeApi, deps);
  ctrl.scanDom();

  const host = container.querySelector(`[${overlayLib.OVERLAY_HOST_ATTR}]`);
  assert.ok(host, 'pill should be attached by early scan');
  host._rect = { width: 110, height: 32, left: 520, top: 10, right: 630, bottom: 42 };
  assert.equal(host.style.left, undefined);

  resolveStorage({ [constants.STORAGE_KEYS.PILL_POSITION]: { relX: 0, relY: 1 } });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(host.style.left, '8px');
  assert.equal(host.style.top, '320px');

  ctrl.destroy();
});
