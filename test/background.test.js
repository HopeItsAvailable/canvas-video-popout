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

  // Nested wrapper iframe receives initialTime without consuming it for the inner player frame
  const outerCtx = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 9 }
  );
  assert.equal(outerCtx.isPopoutChild, true);
  assert.equal(outerCtx.initialTime, 75.5);
  assert.equal(outerCtx.shouldAutoPlay, true);
  assert.equal(outerCtx.playbackRate, 1.5);

  const innerCtx = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 10 }
  );
  assert.equal(innerCtx.isPopoutChild, true);
  assert.equal(innerCtx.initialTime, 75.5);
  assert.equal(innerCtx.shouldAutoPlay, true);

  // Once a child frame reports video attachment/playback, initialTime is consumed
  await bgAfterRestart.dispatchMessage(
    {
      type: MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE,
      sessionId: res.sessionId,
      currentTime: 76,
      paused: false
    },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 10 }
  );

  const afterAttachCtx = await bgAfterRestart.dispatchMessage(
    { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
    { tab: { id: res.tabId, windowId: res.windowId }, frameId: 11 }
  );
  assert.equal(afterAttachCtx.isPopoutChild, true);
  assert.equal(afterAttachCtx.initialTime, 0);
  assert.equal(afterAttachCtx.shouldAutoPlay, false);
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

test('background reuses existing pop-out window for the same source tab', async () => {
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
});

test('background persists session before windows.create and tabs.update so early GET_SESSION succeeds', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  let earlyCreateSessionRes = null;
  const origCreate = chromeApi.windows.create.bind(chromeApi.windows);
  chromeApi.windows.create = async (createData) => {
    const sessId = new URL(createData.url).searchParams.get('session');
    earlyCreateSessionRes = await bg.dispatchMessage(
      { type: MESSAGE_TYPES.GET_SESSION, sessionId: sessId },
      { tab: { id: 500, windowId: 100 }, frameId: 0 }
    );
    return origCreate(createData);
  };

  let earlyUpdateSessionRes = null;
  const origTabsUpdate = chromeApi.tabs.update.bind(chromeApi.tabs);
  chromeApi.tabs.update = async (tabId, updateProperties) => {
    const sessId = new URL(updateProperties.url).searchParams.get('session');
    earlyUpdateSessionRes = await bg.dispatchMessage(
      { type: MESSAGE_TYPES.GET_SESSION, sessionId: sessId },
      { tab: { id: tabId, windowId: 100 }, frameId: 0 }
    );
    return origTabsUpdate(tabId, updateProperties);
  };

  const first = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L1', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' }]
    },
    { tab: { id: 91, windowId: 4 }, frameId: 0 }
  );
  assert.equal(first.ok, true);
  assert.equal(earlyCreateSessionRes && earlyCreateSessionRes.ok, true);

  const second = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L2', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' }]
    },
    { tab: { id: 91, windowId: 4 }, frameId: 0 }
  );
  assert.equal(second.ok, true);
  assert.equal(earlyUpdateSessionRes && earlyUpdateSessionRes.ok, true);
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

test('concurrent GET_FRAME_CONTEXT calls for the same tab receive identical tabNonce', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const [topCtx, childCtx, nestedCtx] = await Promise.all([
    bg.dispatchMessage({ type: MESSAGE_TYPES.GET_FRAME_CONTEXT }, { tab: { id: 303 }, frameId: 0 }),
    bg.dispatchMessage({ type: MESSAGE_TYPES.GET_FRAME_CONTEXT }, { tab: { id: 303 }, frameId: 2 }),
    bg.dispatchMessage({ type: MESSAGE_TYPES.GET_FRAME_CONTEXT }, { tab: { id: 303 }, frameId: 5 })
  ]);

  assert.ok(topCtx.tabNonce, 'top frame should receive a non-empty tabNonce');
  assert.equal(childCtx.tabNonce, topCtx.tabNonce, 'child frame must receive the exact same tabNonce');
  assert.equal(nestedCtx.tabNonce, topCtx.tabNonce, 'nested frame must receive the exact same tabNonce');
});

test('background registers tab-scoped DNR session rule before GET_SESSION returns and removes it on close', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const eventLog = [];
  const origUpdateSessionRules = chromeApi.declarativeNetRequest.updateSessionRules.bind(
    chromeApi.declarativeNetRequest
  );
  chromeApi.declarativeNetRequest.updateSessionRules = async (opts) => {
    eventLog.push({ type: 'dnrUpdate', opts: structuredClone(opts) });
    return origUpdateSessionRules(opts);
  };

  // Simulate GET_SESSION firing early during windows.create before handleOpenPopout completes
  let earlySessionRes = null;
  let rulesActiveWhenGetSessionReturned = null;
  const origCreate = chromeApi.windows.create.bind(chromeApi.windows);
  chromeApi.windows.create = async (createData) => {
    const sessId = new URL(createData.url).searchParams.get('session');
    const created = await origCreate(createData);
    const popoutTabId = created.tabs[0].id;
    earlySessionRes = await bg.dispatchMessage(
      { type: MESSAGE_TYPES.GET_SESSION, sessionId: sessId },
      { tab: { id: popoutTabId, windowId: created.id }, frameId: 0 }
    );
    eventLog.push({ type: 'getSessionReturned', tabId: popoutTabId });
    rulesActiveWhenGetSessionReturned = await chromeApi.declarativeNetRequest.getSessionRules();
    return created;
  };

  const opened = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [
        {
          index: 0,
          title: 'LTI Lecture',
          src: 'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fv1',
          type: 'iframe'
        }
      ],
      activeIndex: 0
    },
    { tab: { id: 77, windowId: 12 }, frameId: 0 }
  );

  assert.equal(opened.ok, true);
  assert.equal(earlySessionRes && earlySessionRes.ok, true);

  // DNR rule must have been registered BEFORE GET_SESSION returned to popout.js
  const firstDnrIdx = eventLog.findIndex((e) => e.type === 'dnrUpdate');
  const getSessionReturnIdx = eventLog.findIndex((e) => e.type === 'getSessionReturned');
  assert.ok(firstDnrIdx !== -1 && getSessionReturnIdx !== -1, 'expected both DNR update and GET_SESSION return');
  assert.ok(firstDnrIdx < getSessionReturnIdx, 'DNR session rule must be registered before GET_SESSION returns');

  // Verify the exact rule shape: strictly scoped to popoutTabId and sub_frame
  assert.equal(rulesActiveWhenGetSessionReturned.length, 1);
  const rule = rulesActiveWhenGetSessionReturned[0];
  assert.equal(rule.action.type, 'modifyHeaders');
  assert.deepEqual(rule.action.responseHeaders, [
    { header: 'x-frame-options', operation: 'remove' },
    { header: 'content-security-policy', operation: 'remove' }
  ]);
  assert.deepEqual(rule.condition.tabIds, [opened.tabId]);
  assert.deepEqual(rule.condition.resourceTypes, ['sub_frame']);
  assert.equal('urlFilter' in rule.condition, false);

  // Closing an unrelated non-popout tab must NOT remove the pop-out rule or issue any DNR update
  const updateCountBeforeUnrelatedClose = chromeApi._calls.dnrUpdateSessionRules.length;
  await bg.handleTabRemoved(999);
  assert.equal(chromeApi._calls.dnrUpdateSessionRules.length, updateCountBeforeUnrelatedClose);
  assert.equal((await chromeApi.declarativeNetRequest.getSessionRules()).length, 1);

  // Closing the pop-out window removes the session rule cleanly
  await bg.handleWindowRemoved(opened.windowId);
  const rulesAfterClose = await chromeApi.declarativeNetRequest.getSessionRules();
  assert.deepEqual(rulesAfterClose, []);
});

test('background removes pop-out DNR session rule on tabs.onRemoved even if windows.onRemoved did not fire', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const opened = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'Lecture 1', src: 'https://canvas.asu.edu/courses/1/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2F1', type: 'iframe' }],
      activeIndex: 0
    },
    { tab: { id: 60, windowId: 5 }, frameId: 0 }
  );

  assert.equal((await chromeApi.declarativeNetRequest.getSessionRules()).length, 1);

  await bg.handleTabRemoved(opened.tabId);
  assert.deepEqual(await chromeApi.declarativeNetRequest.getSessionRules(), []);
});

test('background refreshes DNR session rule before tabs.update when reusing an existing pop-out window', async () => {
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const first = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L1', src: 'https://canvas.asu.edu/courses/1/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2F1', type: 'iframe' }]
    },
    { tab: { id: 88, windowId: 3 }, frameId: 0 }
  );

  // Clear rule to verify reuse re-installs it BEFORE tabs.update runs
  await chromeApi.declarativeNetRequest.updateSessionRules({
    removeRuleIds: (await chromeApi.declarativeNetRequest.getSessionRules()).map((r) => r.id)
  });

  let rulesDuringTabsUpdate = null;
  const origTabsUpdate = chromeApi.tabs.update.bind(chromeApi.tabs);
  chromeApi.tabs.update = async (tabId, updateProperties) => {
    rulesDuringTabsUpdate = await chromeApi.declarativeNetRequest.getSessionRules();
    return origTabsUpdate(tabId, updateProperties);
  };

  const second = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [{ index: 0, title: 'L2', src: 'https://canvas.asu.edu/courses/1/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2F2', type: 'iframe' }]
    },
    { tab: { id: 88, windowId: 3 }, frameId: 0 }
  );

  assert.equal(second.windowId, first.windowId);
  assert.equal(rulesDuringTabsUpdate.length, 1);
  assert.deepEqual(rulesDuringTabsUpdate[0].condition.tabIds, [first.tabId]);
  assert.deepEqual(rulesDuringTabsUpdate[0].condition.resourceTypes, ['sub_frame']);
});

test('background registers and removes DNR session rule for INT32_MAX tabId', async () => {
  const INT32_MAX_TAB_ID = 2147483647;
  const chromeApi = createMockChrome();
  const bg = createBackgroundController(chromeApi);

  const origCreate = chromeApi.windows.create.bind(chromeApi.windows);
  chromeApi.windows.create = async (createData) => {
    const win = await origCreate(createData);
    win.tabs[0].id = INT32_MAX_TAB_ID;
    return win;
  };

  const opened = await bg.dispatchMessage(
    {
      type: MESSAGE_TYPES.OPEN_POPOUT,
      playlist: [
        {
          index: 0,
          title: 'Lecture 1',
          src: 'https://canvas.asu.edu/courses/1/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2F1',
          type: 'iframe'
        }
      ],
      activeIndex: 0
    },
    { tab: { id: 61, windowId: 6 }, frameId: 0 }
  );

  assert.equal(opened.ok, true);
  assert.equal(opened.tabId, INT32_MAX_TAB_ID);

  const rules = await chromeApi.declarativeNetRequest.getSessionRules();
  assert.equal(rules.length, 1);
  assert.equal(rules[0].id, INT32_MAX_TAB_ID);
  assert.ok(rules[0].id >= 1 && rules[0].id <= 2147483647);
  assert.deepEqual(rules[0].condition.tabIds, [INT32_MAX_TAB_ID]);

  const fetched = await bg.dispatchMessage(
    { type: MESSAGE_TYPES.GET_SESSION, sessionId: opened.sessionId },
    { tab: { id: INT32_MAX_TAB_ID, windowId: opened.windowId }, frameId: 0 }
  );
  assert.equal(fetched.ok, true);
  assert.equal((await chromeApi.declarativeNetRequest.getSessionRules()).length, 1);

  await bg.handleWindowRemoved(opened.windowId);
  assert.deepEqual(await chromeApi.declarativeNetRequest.getSessionRules(), []);
});
