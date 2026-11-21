'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundController } = require('../background.js');
const constants = require('../src/lib/constants.js');
const { createMockChrome } = require('./helpers/mock-chrome.js');

const { MESSAGE_TYPES, STORAGE_KEYS } = constants;

test('background OPEN_POPOUT extracts playlist from top frame, pauses source tab, and creates regular tileable popup window', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const sourceTabId = 42;
  chromeApi._setTabMessageHandler(sourceTabId, (msg) => {
    if (msg.type === MESSAGE_TYPES.EXTRACT_PLAYLIST) {
      return {
        pageTitle: 'Lecture Playlist: MapReduce',
        pageUrl: 'https://canvas.asu.edu/courses/261700/pages/lecture-playlist',
        playlist: [
          { index: 0, title: 'Video 1', src: 'https://mediaplus.asu.edu/embed/v1', type: 'iframe' },
          { index: 1, title: 'Video 2', src: 'https://mediaplus.asu.edu/embed/v2', type: 'iframe' }
        ]
      };
    }
    return { ok: true };
  });

  const res = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      activeSrc: 'https://mediaplus.asu.edu/embed/v2',
      currentTime: 75.5,
      wasPlaying: true,
      playbackRate: 1.5
    },
    { tab: { id: sourceTabId, windowId: 7, title: 'Canvas' }, frameId: 3, url: 'https://mediaplus.asu.edu/embed/v2' }
  );

  assert.equal(res.ok, true);
  assert.ok(res.sessionId);
  assert.equal(chromeApi._calls.windowsCreate.length, 1);

  const winArgs = chromeApi._calls.windowsCreate[0];
  assert.equal(winArgs.type, 'popup');
  assert.equal(winArgs.width, 960);
  assert.equal(winArgs.height, 600);
  assert.equal('alwaysOnTop' in winArgs, false, 'must be a regular tileable window, not always-on-top');
  assert.ok(winArgs.url.includes('src/popout/popout.html?session='));

  // Source tab must have received PAUSE_ALL so audio never double-plays
  const pauseMsg = chromeApi._calls.tabMessages.find(
    (c) => c.tabId === sourceTabId && c.message.type === MESSAGE_TYPES.PAUSE_ALL
  );
  assert.ok(pauseMsg, 'expected PAUSE_ALL sent to source Canvas tab');

  // Verify ephemeral-safe persistence: a brand-new controller instance can read the session from storage!
  const bgAfterRestart = createBackgroundController(chromeApi);
  const fetched = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_SESSION, sessionId: res.sessionId },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 0 }
  );

  assert.equal(fetched.ok, true);
  assert.equal(fetched.session.activeIndex, 1);
  assert.equal(fetched.session.currentTime, 75.5);
  assert.equal(fetched.session.playbackRate, 1.5);
  assert.equal(fetched.session.playlist.length, 2);

  // Popout child iframe requests context: receives initialTime once, then 0 on subsequent loads
  const firstCtx = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 9 }
  );
  assert.equal(firstCtx.isPopoutChild, true);
  assert.equal(firstCtx.initialTime, 75.5);
  assert.equal(firstCtx.shouldAutoPlay, true);
  assert.equal(firstCtx.playbackRate, 1.5);

  const secondCtx = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 10 }
  );
  assert.equal(secondCtx.isPopoutChild, true);
  assert.equal(secondCtx.initialTime, 0);
  assert.equal(secondCtx.shouldAutoPlay, false);
});

test('background broadcasts speed changes and restores playback state to source tab when popout closes', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const opened = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'Lecture 1', src: 'https://mediaplus.asu.edu/embed/l1', type: 'iframe' }],
      activeIndex: 0,
      currentTime: 20,
      playbackRate: 1.25
    },
    { tab: { id: 15, windowId: 2 }, frameId: 0 }
  );

  // Broadcast new speed 1.75x from popout window
  const speedRes = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.BROADCAST_SPEED_TO_TAB,
      sessionId: opened.sessionId,
      playbackRate: 1.75
    },
    { tab: { id: opened.tabId, windowId: opened.windowId }, frameId: 0 }
  );
  assert.equal(speedRes.ok, true);
  assert.equal(speedRes.playbackRate, 1.75);

  const stored = await chromeApi.storage.local.get(STORAGE_KEYS.PLAYBACK_RATE);
  assert.equal(stored[STORAGE_KEYS.PLAYBACK_RATE], 1.75);

  // Hosted iframe sends live timestamp update
  await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE,
      sessionId: opened.sessionId,
      currentTime: 215.4,
      paused: false,
      hasCaptions: true,
      captionsEnabled: true
    },
    { tab: { id: opened.tabId, windowId: opened.windowId }, frameId: 5 }
  );

  // Pop-out window closes -> source tab receives RESTORE_FROM_POPOUT with latest time & speed
  await bg.handleWindowRemoved(opened.windowId);

  const restoreCall = chromeApi._calls.tabMessages.find(
    (c) => c.tabId === 15 && c.message.type === MESSAGE_TYPES.RESTORE_FROM_POPOUT
  );
  assert.ok(restoreCall, 'expected RESTORE_FROM_POPOUT on source tab');
  assert.equal(restoreCall.message.currentTime, 215.4);
  assert.equal(restoreCall.message.playbackRate, 1.75);
  assert.equal(restoreCall.message.activeSrc, 'https://mediaplus.asu.edu/embed/l1');

  // Session should be cleaned up after close
  const afterClose = await bg.dispatchMessage(
    { type: MESSAGE_TYPES.GET_SESSION, sessionId: opened.sessionId },
    { tab: { id: opened.tabId }, frameId: 0 }
  );
  assert.equal(afterClose.ok, false);
});

test('background reuses existing pop-out window for the same source tab and routes TOGGLE_ZEN', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const first = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L1', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' }]
    },
    { tab: { id: 88, windowId: 3 }, frameId: 0 }
  );

  const second = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L2', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' }]
    },
    { tab: { id: 88, windowId: 3 }, frameId: 0 }
  );

  assert.equal(chromeApi._calls.windowsCreate.length, 1, 'should reuse existing popout window');
  assert.equal(second.windowId, first.windowId);
  assert.equal(chromeApi._calls.tabsUpdate.length, 1);

  await bg.dispatchMessage(
    { type: MESSAGE_TYPES.TOGGLE_ZEN, sessionId: second.sessionId, focusSource: true, forceEnable: true },
    { tab: { id: second.tabId }, frameId: 0 }
  );

  const zenCall = chromeApi._calls.tabMessages.find(
    (c) => c.tabId === 88 && c.message.type === MESSAGE_TYPES.TOGGLE_ZEN
  );
  assert.ok(zenCall);
  assert.equal(zenCall.message.forceEnable, true);
});

test('background OPEN_POPOUT falls back to visibleActiveSrc when redirected subframe URL differs from LTI wrapper', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const sourceTabId = 55;
  chromeApi._setTabMessageHandler(sourceTabId, (msg) => {
    if (msg.type === MESSAGE_TYPES.EXTRACT_PLAYLIST) {
      return {
        pageTitle: 'Lecture Playlist',
        pageUrl: 'https://canvas.asu.edu/courses/261700/pages/playlist',
        visibleActiveSrc: 'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fvid2',
        playlist: [
          { index: 0, title: 'Video 1', src: 'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fvid1', type: 'iframe' },
          { index: 1, title: 'Video 2', src: 'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fvid2', type: 'iframe' }
        ]
      };
    }
    return { ok: true };
  });

  const res = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      activeSrc: 'https://cdnapisec.kaltura.com/p/999/sp/999/embedIframeJs/uiconf_id/12345'
    },
    { tab: { id: sourceTabId, windowId: 7 }, frameId: 4 }
  );

  assert.equal(res.ok, true);
  const fetched = await bg.dispatchMessage(
    { type: MESSAGE_TYPES.GET_SESSION, sessionId: res.sessionId },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 0 }
  );
  assert.equal(fetched.session.activeIndex, 1);
});
