(function (root) {
  'use strict';

  if (typeof importScripts === 'function') {
    importScripts(
      'src/lib/constants.js',
      'src/lib/url.js',
      'src/lib/playlist.js',
      'src/lib/session.js',
      'src/lib/messaging.js'
    );
  }

  function resolveDeps(injected) {
    if (injected) return injected;
    if (typeof module === 'object' && module.exports) {
      return {
        constants: require('./src/lib/constants.js'),
        url: require('./src/lib/url.js'),
        playlist: require('./src/lib/playlist.js'),
        session: require('./src/lib/session.js'),
        messaging: require('./src/lib/messaging.js')
      };
    }
    return root.__CVP__;
  }

  function createBackgroundController(chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, playlist, session, messaging } = deps;
    const { STORAGE_KEYS, MESSAGE_TYPES } = constants;

    function sessionArea() {
      return messaging.getSessionStorage(chromeApi);
    }

    function localArea() {
      return messaging.getLocalStorage(chromeApi);
    }

    async function readSessions() {
      const data = await messaging.storageGet(sessionArea(), [
        STORAGE_KEYS.SESSIONS,
        STORAGE_KEYS.WINDOW_MAP
      ]);
      return {
        sessions: data[STORAGE_KEYS.SESSIONS] || {},
        windowMap: data[STORAGE_KEYS.WINDOW_MAP] || {}
      };
    }

    async function writeSessions(sessions, windowMap) {
      await messaging.storageSet(sessionArea(), {
        [STORAGE_KEYS.SESSIONS]: sessions,
        [STORAGE_KEYS.WINDOW_MAP]: windowMap
      });
    }

    async function getWindowBounds() {
      const data = await messaging.storageGet(localArea(), [STORAGE_KEYS.WINDOW_BOUNDS]);
      const saved = data[STORAGE_KEYS.WINDOW_BOUNDS] || {};
      const width = Number.isFinite(saved.width)
        ? Math.max(constants.MIN_POPOUT_WIDTH, Math.round(saved.width))
        : constants.DEFAULT_POPOUT_WIDTH;
      const height = Number.isFinite(saved.height)
        ? Math.max(constants.MIN_POPOUT_HEIGHT, Math.round(saved.height))
        : constants.DEFAULT_POPOUT_HEIGHT;
      return { width, height };
    }

    const pendingTabNonces = new Map();
    const pendingDnrOps = new Map();

    function getPopoutDnrRuleId(tabId) {
      return tabId;
    }

    function buildPopoutDnrRule(tabId) {
      return {
        id: getPopoutDnrRuleId(tabId),
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: [
            { header: 'x-frame-options', operation: 'remove' },
            { header: 'content-security-policy', operation: 'remove' }
          ]
        },
        condition: {
          tabIds: [tabId],
          resourceTypes: ['sub_frame']
        }
      };
    }

    async function runTabDnrOp(tabId, op) {
      const key = String(tabId);
      const prev = pendingDnrOps.get(key) || null;
      const current = (async () => {
        if (prev) {
          try {
            await prev;
          } catch {
            // Ignore prior failure and run the latest operation.
          }
        }
        return op();
      })();
      pendingDnrOps.set(key, current);
      try {
        return await current;
      } finally {
        if (pendingDnrOps.get(key) === current) {
          pendingDnrOps.delete(key);
        }
      }
    }

    async function ensurePopoutDnrRule(tabId) {
      if (!Number.isInteger(tabId) || tabId <= 0) return false;
      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (!dnr || typeof dnr.updateSessionRules !== 'function') return false;
      const rule = buildPopoutDnrRule(tabId);
      return runTabDnrOp(tabId, async () => {
        try {
          await dnr.updateSessionRules({
            removeRuleIds: [rule.id],
            addRules: [rule]
          });
          return true;
        } catch {
          return false;
        }
      });
    }

    async function removePopoutDnrRule(tabId) {
      if (!Number.isInteger(tabId) || tabId <= 0) return false;
      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (!dnr || typeof dnr.updateSessionRules !== 'function') return false;
      const ruleId = getPopoutDnrRuleId(tabId);
      return runTabDnrOp(tabId, async () => {
        try {
          await dnr.updateSessionRules({
            removeRuleIds: [ruleId]
          });
          return true;
        } catch {
          return false;
        }
      });
    }

    async function getTabById(tabId) {
      if (!Number.isInteger(tabId) || tabId <= 0) return null;
      if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.get !== 'function') return null;
      try {
        return (await chromeApi.tabs.get(tabId)) || null;
      } catch {
        return null;
      }
    }

    async function resolvePopoutTab(sessionId, record, sender) {
      if (sender && sender.tab && Number.isInteger(sender.tab.id) && sender.tab.id > 0) {
        return {
          tabId: sender.tab.id,
          windowId: Number.isInteger(sender.tab.windowId) ? sender.tab.windowId : null
        };
      }
      if (record && Number.isInteger(record.popoutTabId) && record.popoutTabId > 0) {
        return {
          tabId: record.popoutTabId,
          windowId: Number.isInteger(record.popoutWindowId) ? record.popoutWindowId : null
        };
      }
      if (
        sessionId &&
        chromeApi &&
        chromeApi.runtime &&
        typeof chromeApi.runtime.getURL === 'function' &&
        chromeApi.tabs &&
        typeof chromeApi.tabs.query === 'function'
      ) {
        try {
          const popoutUrl = chromeApi.runtime.getURL(
            `src/popout/popout.html?session=${encodeURIComponent(sessionId)}`
          );
          const matches = await chromeApi.tabs.query({ url: popoutUrl });
          const match = Array.isArray(matches)
            ? matches.find((t) => t && Number.isInteger(t.id) && t.id > 0)
            : null;
          if (match) {
            return {
              tabId: match.id,
              windowId: Number.isInteger(match.windowId) ? match.windowId : null
            };
          }
        } catch {
          // Ignore query errors and fall through.
        }
      }
      return { tabId: null, windowId: null };
    }

    function removeWindowMapEntriesForSession(windowMap, sessionId) {
      for (const [winKey, mappedSessionId] of Object.entries(windowMap)) {
        if (mappedSessionId === sessionId) {
          delete windowMap[winKey];
        }
      }
    }

    async function finalizeClosedPopoutSession(record) {
      if (!record) return;
      if (Number.isInteger(record.popoutTabId) && record.popoutTabId > 0) {
        await removePopoutDnrRule(record.popoutTabId);
      }
      if (record.sourceTabId === null) return;
      const activeItem = session.getActiveItem(record);
      await messaging.sendTabMessage(
        record.sourceTabId,
        {
          type: MESSAGE_TYPES.RESTORE_FROM_POPOUT,
          activeSrc: activeItem ? activeItem.src : '',
          currentTime: record.currentTime || 0
        },
        undefined,
        chromeApi
      );
    }

    async function getOrCreateTabNonce(tabId) {
      if (!Number.isInteger(tabId)) return '';
      const key = String(tabId);
      if (pendingTabNonces.has(key)) {
        return pendingTabNonces.get(key);
      }
      const promise = (async () => {
        const data = await messaging.storageGet(sessionArea(), [STORAGE_KEYS.TAB_NONCES]);
        const nonces = data[STORAGE_KEYS.TAB_NONCES] || {};
        if (nonces[key]) return nonces[key];
        const nonce = session.createSessionId();
        nonces[key] = nonce;
        await messaging.storageSet(sessionArea(), { [STORAGE_KEYS.TAB_NONCES]: nonces });
        return nonce;
      })();
      pendingTabNonces.set(key, promise);
      try {
        return await promise;
      } finally {
        pendingTabNonces.delete(key);
      }
    }

    async function clearTabNonce(tabId) {
      if (!Number.isInteger(tabId)) return;
      const data = await messaging.storageGet(sessionArea(), [STORAGE_KEYS.TAB_NONCES]);
      const nonces = data[STORAGE_KEYS.TAB_NONCES] || {};
      if (Object.prototype.hasOwnProperty.call(nonces, String(tabId))) {
        delete nonces[String(tabId)];
        await messaging.storageSet(sessionArea(), { [STORAGE_KEYS.TAB_NONCES]: nonces });
      }
    }

    async function findSessionByPopoutTab(tabId) {
      if (!Number.isInteger(tabId)) return null;
      const { sessions } = await readSessions();
      for (const item of Object.values(sessions)) {
        if (item && item.popoutTabId === tabId) {
          return item;
        }
      }
      return null;
    }

    async function handleOpenPopout(message, sender) {
      const sourceTabId =
        Number.isInteger(message.sourceTabId)
          ? message.sourceTabId
          : sender && sender.tab && Number.isInteger(sender.tab.id)
            ? sender.tab.id
            : null;
      const sourceWindowId =
        sender && sender.tab && Number.isInteger(sender.tab.windowId)
          ? sender.tab.windowId
          : null;

      let items = Array.isArray(message.playlist) ? message.playlist : [];
      let sourcePageTitle = message.sourcePageTitle || (sender && sender.tab && sender.tab.title) || 'Canvas Lecture';
      let sourcePageUrl = message.sourcePageUrl || (sender && sender.tab && sender.tab.url) || '';
      let visibleActiveSrc = '';

      // If opened from a subframe (or playlist missing), fetch full playlist from the top frame.
      if (sourceTabId !== null && (items.length === 0 || (sender && sender.frameId !== 0))) {
        const extracted = await messaging.sendTabMessage(
          sourceTabId,
          { type: MESSAGE_TYPES.EXTRACT_PLAYLIST },
          { frameId: 0 },
          chromeApi
        );
        if (extracted && Array.isArray(extracted.playlist) && extracted.playlist.length > 0) {
          items = extracted.playlist;
        }
        if (extracted && extracted.visibleActiveSrc) {
          visibleActiveSrc = extracted.visibleActiveSrc;
        }
        if (extracted && extracted.pageTitle) {
          sourcePageTitle = extracted.pageTitle;
        }
        if (extracted && extracted.pageUrl) {
          sourcePageUrl = extracted.pageUrl;
        }
      }

      const activeSrc = message.activeSrc || (sender && sender.url) || '';
      if (items.length === 0 && activeSrc) {
        items = [
          {
            index: 0,
            title: message.activeTitle || sourcePageTitle || 'Video 1',
            src: activeSrc,
            type: message.activeType === 'video' ? 'video' : 'iframe',
            tracks: Array.isArray(message.tracks) ? message.tracks : undefined
          }
        ];
      }

      const sanitized = session.sanitizePlaylist(items);
      if (sanitized.length === 0) {
        return { ok: false, error: 'No playable video or iframe found on this page.' };
      }

      let activeIndex;
      if (Number.isInteger(message.activeIndex)) {
        activeIndex = session.clampIndex(message.activeIndex, sanitized.length);
      } else {
        const matchedIdx = playlist.findActiveItemIndex(sanitized, activeSrc);
        const directMatch =
          activeSrc &&
          sanitized[matchedIdx] &&
          (sanitized[matchedIdx].src === activeSrc || deps.url.urlsMatchLoosely(sanitized[matchedIdx].src, activeSrc));
        activeIndex = directMatch
          ? matchedIdx
          : visibleActiveSrc
            ? playlist.findActiveItemIndex(sanitized, visibleActiveSrc)
            : matchedIdx;
      }

      // Pause all videos in the source Canvas tab so audio never double-plays.
      if (sourceTabId !== null) {
        await messaging.sendTabMessage(
          sourceTabId,
          { type: MESSAGE_TYPES.PAUSE_ALL },
          undefined,
          chromeApi
        );
      }

      const newSession = session.createSession({
        sourceTabId,
        sourceWindowId,
        sourcePageTitle,
        sourcePageUrl,
        playlist: sanitized,
        activeIndex,
        currentTime: message.currentTime || 0,
        wasPlaying: Boolean(message.wasPlaying)
      });

      const popoutUrl = chromeApi.runtime.getURL(
        `src/popout/popout.html?session=${encodeURIComponent(newSession.sessionId)}`
      );

      const { sessions, windowMap } = await readSessions();

      // Reuse an existing pop-out window/tab for the same source tab if still open.
      let existingWinId = null;
      let previousPopoutTabId = null;
      if (sourceTabId !== null) {
        for (const [sessId, existing] of Object.entries(sessions)) {
          if (existing && existing.sourceTabId === sourceTabId) {
            if (Number.isInteger(existing.popoutWindowId)) {
              existingWinId = existing.popoutWindowId;
            }
            if (Number.isInteger(existing.popoutTabId) && existing.popoutTabId > 0) {
              previousPopoutTabId = existing.popoutTabId;
            }
            delete sessions[sessId];
            removeWindowMapEntriesForSession(windowMap, sessId);
            break;
          }
        }
      }

      sessions[newSession.sessionId] = newSession;
      await writeSessions(sessions, windowMap);

      let createdWindow = null;
      let reusedTabId = null;
      if (previousPopoutTabId !== null) {
        const liveExistingTab = await getTabById(previousPopoutTabId);
        if (liveExistingTab && Number.isInteger(liveExistingTab.id)) {
          try {
            await ensurePopoutDnrRule(liveExistingTab.id);
            await chromeApi.tabs.update(liveExistingTab.id, { url: popoutUrl, active: true });
            if (Number.isInteger(liveExistingTab.windowId) && chromeApi.windows && typeof chromeApi.windows.update === 'function') {
              await chromeApi.windows.update(liveExistingTab.windowId, { focused: true });
            }
            reusedTabId = liveExistingTab.id;
            createdWindow = {
              id: Number.isInteger(liveExistingTab.windowId) ? liveExistingTab.windowId : existingWinId,
              tabs: [liveExistingTab]
            };
          } catch {
            reusedTabId = null;
            createdWindow = null;
          }
        }
      }

      if (!createdWindow && existingWinId !== null && chromeApi.windows && typeof chromeApi.windows.get === 'function') {
        try {
          const existingWin = await chromeApi.windows.get(existingWinId, { populate: true });
          const winTabs = existingWin && Array.isArray(existingWin.tabs) ? existingWin.tabs : [];
          const targetTab =
            (previousPopoutTabId !== null && winTabs.find((t) => t && t.id === previousPopoutTabId)) ||
            (previousPopoutTabId === null ? winTabs[0] : null);
          if (targetTab && Number.isInteger(targetTab.id)) {
            await ensurePopoutDnrRule(targetTab.id);
            await chromeApi.tabs.update(targetTab.id, { url: popoutUrl, active: true });
            await chromeApi.windows.update(existingWin.id, { focused: true });
            reusedTabId = targetTab.id;
            createdWindow = existingWin;
          }
        } catch {
          createdWindow = null;
        }
      }

      if (!createdWindow) {
        const bounds = await getWindowBounds();
        createdWindow = await chromeApi.windows.create({
          url: popoutUrl,
          type: 'popup',
          width: bounds.width,
          height: bounds.height,
          focused: true
        });
      }

      const popoutWindowId = createdWindow && Number.isInteger(createdWindow.id) ? createdWindow.id : null;
      const popoutTabId =
        reusedTabId !== null
          ? reusedTabId
          : createdWindow && Array.isArray(createdWindow.tabs) && createdWindow.tabs[0] && Number.isInteger(createdWindow.tabs[0].id)
            ? createdWindow.tabs[0].id
            : null;

      if (previousPopoutTabId !== null && previousPopoutTabId !== popoutTabId) {
        await removePopoutDnrRule(previousPopoutTabId);
      }
      if (popoutTabId !== null) {
        await ensurePopoutDnrRule(popoutTabId);
      }

      const latest = await readSessions();
      const persisted = latest.sessions[newSession.sessionId] || newSession;
      if (popoutWindowId !== null && persisted.popoutWindowId === null) {
        persisted.popoutWindowId = popoutWindowId;
        latest.windowMap[String(popoutWindowId)] = newSession.sessionId;
      }
      if (popoutTabId !== null) {
        persisted.popoutTabId = popoutTabId;
      }
      latest.sessions[newSession.sessionId] = persisted;
      await writeSessions(latest.sessions, latest.windowMap);

      return {
        ok: true,
        sessionId: newSession.sessionId,
        windowId: persisted.popoutWindowId,
        tabId: persisted.popoutTabId
      };
    }

    async function handleGetSession(message, sender) {
      const sessionId = message && message.sessionId;
      if (!sessionId) return { ok: false, error: 'Missing sessionId' };
      const { sessions, windowMap } = await readSessions();
      const record = sessions[sessionId];
      if (!record) return { ok: false, error: 'Session not found' };

      const resolved = await resolvePopoutTab(sessionId, record, sender);

      // Ensure popoutTabId/popoutWindowId are recorded if windows.create omitted tabs array
      // or if the pop-out tab moved to another window.
      let changed = false;
      if (resolved.tabId !== null && record.popoutTabId !== resolved.tabId) {
        record.popoutTabId = resolved.tabId;
        changed = true;
      }
      if (resolved.windowId !== null && record.popoutWindowId !== resolved.windowId) {
        removeWindowMapEntriesForSession(windowMap, sessionId);
        record.popoutWindowId = resolved.windowId;
        windowMap[String(resolved.windowId)] = sessionId;
        changed = true;
      }
      if (changed) {
        sessions[sessionId] = record;
        await writeSessions(sessions, windowMap);
      }

      if (resolved.tabId !== null) {
        await ensurePopoutDnrRule(resolved.tabId);
      }

      return { ok: true, session: record };
    }

    async function handleUpdateSession(message, sender) {
      const sessionId = message && message.sessionId;
      if (!sessionId) return { ok: false };
      const { sessions, windowMap } = await readSessions();
      let record = sessions[sessionId];
      if (!record) return { ok: false };

      const isNavigation = Number.isInteger(message.activeIndex);
      if (isNavigation) {
        record = session.navigateSession(record, message.activeIndex);
      }
      if (message.patch && typeof message.patch === 'object') {
        record = session.updateSessionPlayback(record, message.patch);
      }
      sessions[sessionId] = record;
      await writeSessions(sessions, windowMap);

      if (isNavigation) {
        const resolved = await resolvePopoutTab(sessionId, record, sender);
        if (resolved.tabId !== null) {
          await ensurePopoutDnrRule(resolved.tabId);
        }
      }

      return { ok: true, session: record };
    }

    async function handleGetFrameContext(sender) {
      const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;

      if (tabId !== null) {
        const popoutSession = await findSessionByPopoutTab(tabId);
        if (popoutSession) {
          const isChildFrame = sender.frameId !== 0;
          const shouldSeedTime = isChildFrame && !popoutSession.initialTimeConsumed;
          const initialTime = shouldSeedTime ? popoutSession.currentTime : 0;
          const shouldAutoPlay = shouldSeedTime && popoutSession.wasPlaying;

          return {
            ok: true,
            isPopoutChild: isChildFrame,
            sessionId: popoutSession.sessionId,
            initialTime,
            shouldAutoPlay,
            activeIndex: popoutSession.activeIndex
          };
        }
      }

      const tabNonce = await getOrCreateTabNonce(tabId);
      return {
        ok: true,
        isPopoutChild: false,
        tabNonce
      };
    }

    async function handlePopoutPlaybackUpdate(message, sender) {
      const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
      const { sessions, windowMap } = await readSessions();
      let record = message.sessionId ? sessions[message.sessionId] : null;
      if (!record && tabId !== null) {
        record = Object.values(sessions).find((s) => s && s.popoutTabId === tabId) || null;
      }
      if (!record) return { ok: false };

      const updated = session.updateSessionPlayback(record, {
        currentTime: message.currentTime,
        wasPlaying: message.paused === undefined ? undefined : !message.paused,
        initialTimeConsumed: true
      });
      sessions[record.sessionId] = updated;
      await writeSessions(sessions, windowMap);

      return { ok: true };
    }

    async function handleSubframeVideoReady(message, sender) {
      const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
      if (tabId === null || sender.frameId === 0) return { ok: false };
      await messaging.sendTabMessage(
        tabId,
        {
          type: MESSAGE_TYPES.HIDE_IFRAME_PILL,
          frameUrl: message.frameUrl || sender.url || '',
          frameId: sender.frameId
        },
        { frameId: 0 },
        chromeApi
      );
      return { ok: true };
    }

    async function handleWindowRemoved(windowId) {
      const { sessions, windowMap } = await readSessions();
      const key = String(windowId);
      const sessionId = windowMap[key];
      const closedRecords = [];
      let dirty = false;

      const candidateIds = new Set();
      if (sessionId && sessions[sessionId]) {
        candidateIds.add(sessionId);
      }
      for (const [sessId, item] of Object.entries(sessions)) {
        if (item && item.popoutWindowId === windowId) {
          candidateIds.add(sessId);
        }
      }
      if (candidateIds.size === 0) {
        if (key in windowMap) {
          delete windowMap[key];
          await writeSessions(sessions, windowMap);
        }
        return;
      }

      delete windowMap[key];
      dirty = true;

      for (const sessId of candidateIds) {
        const record = sessions[sessId];
        if (!record) continue;

        if (Number.isInteger(record.popoutTabId) && record.popoutTabId > 0) {
          const liveTab = await getTabById(record.popoutTabId);
          if (liveTab && Number.isInteger(liveTab.windowId) && liveTab.windowId !== windowId) {
            // The pop-out tab moved to another window (e.g. "Show as tab"):
            // preserve its session and tab-scoped DNR rule under the new window.
            record.popoutWindowId = liveTab.windowId;
            sessions[sessId] = record;
            windowMap[String(liveTab.windowId)] = sessId;
            await ensurePopoutDnrRule(record.popoutTabId);
            continue;
          }
        }

        delete sessions[sessId];
        removeWindowMapEntriesForSession(windowMap, sessId);
        closedRecords.push(record);
      }

      if (dirty) {
        await writeSessions(sessions, windowMap);
      }

      for (const record of closedRecords) {
        await finalizeClosedPopoutSession(record);
      }
    }

    async function handleTabAttached(tabId, attachInfo) {
      if (!Number.isInteger(tabId) || tabId <= 0) return;
      const newWindowId = attachInfo && Number.isInteger(attachInfo.newWindowId) ? attachInfo.newWindowId : null;
      if (newWindowId === null) return;

      const { sessions, windowMap } = await readSessions();
      for (const [sessId, record] of Object.entries(sessions)) {
        if (record && record.popoutTabId === tabId) {
          removeWindowMapEntriesForSession(windowMap, sessId);
          record.popoutWindowId = newWindowId;
          sessions[sessId] = record;
          windowMap[String(newWindowId)] = sessId;
          await writeSessions(sessions, windowMap);
          await ensurePopoutDnrRule(tabId);
          return;
        }
      }
    }

    async function handleWindowBoundsChanged(win) {
      if (!win || !Number.isInteger(win.id)) return;
      if (win.type && win.type !== 'popup') return;
      const { windowMap } = await readSessions();
      if (!windowMap[String(win.id)]) return;
      if (Number.isFinite(win.width) && Number.isFinite(win.height)) {
        await messaging.storageSet(localArea(), {
          [STORAGE_KEYS.WINDOW_BOUNDS]: {
            width: Math.max(constants.MIN_POPOUT_WIDTH, Math.round(win.width)),
            height: Math.max(constants.MIN_POPOUT_HEIGHT, Math.round(win.height))
          }
        });
      }
    }

    async function handleTabRemoved(tabId) {
      await clearTabNonce(tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) return;

      const { sessions, windowMap } = await readSessions();
      let closedRecord = null;
      for (const [sessId, record] of Object.entries(sessions)) {
        if (record && record.popoutTabId === tabId) {
          closedRecord = record;
          delete sessions[sessId];
          removeWindowMapEntriesForSession(windowMap, sessId);
          break;
        }
      }

      if (closedRecord) {
        await writeSessions(sessions, windowMap);
        await finalizeClosedPopoutSession(closedRecord);
        return;
      }

      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (dnr && typeof dnr.getSessionRules === 'function') {
        try {
          const rules = await dnr.getSessionRules();
          const ruleId = getPopoutDnrRuleId(tabId);
          if (Array.isArray(rules) && rules.some((r) => r && r.id === ruleId)) {
            await removePopoutDnrRule(tabId);
          }
        } catch {
          // Ignore session rule lookup failures for non-popout tabs.
        }
      }
    }

    async function handleActionClicked(tab) {
      if (!tab || !Number.isInteger(tab.id)) return;
      await messaging.sendTabMessage(
        tab.id,
        { type: MESSAGE_TYPES.ACTION_POPOUT_CURRENT },
        { frameId: 0 },
        chromeApi
      );
    }

    async function dispatchMessage(message, sender) {
      if (!message || typeof message !== 'object' || !message.type) {
        return null;
      }

      switch (message.type) {
        case MESSAGE_TYPES.OPEN_POPOUT:
          return handleOpenPopout(message, sender);
        case MESSAGE_TYPES.GET_SESSION:
          return handleGetSession(message, sender);
        case MESSAGE_TYPES.UPDATE_SESSION:
          return handleUpdateSession(message, sender);
        case MESSAGE_TYPES.GET_FRAME_CONTEXT:
          return handleGetFrameContext(sender);
        case MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE:
          return handlePopoutPlaybackUpdate(message, sender);
        case MESSAGE_TYPES.SUBFRAME_VIDEO_READY:
          return handleSubframeVideoReady(message, sender);
        default:
          return null;
      }
    }

    function registerListeners() {
      if (!chromeApi) return;

      if (chromeApi.runtime && chromeApi.runtime.onMessage) {
        chromeApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
          if (!message || typeof message.type !== 'string' || !message.type.startsWith('CVP_')) {
            return undefined;
          }
          (async () => {
            try {
              const result = await dispatchMessage(message, sender);
              sendResponse(result);
            } catch (err) {
              sendResponse({ ok: false, error: err && err.message ? err.message : 'Unexpected error' });
            }
          })();
          return true;
        });
      }

      if (chromeApi.windows && chromeApi.windows.onRemoved) {
        chromeApi.windows.onRemoved.addListener((windowId) => {
          handleWindowRemoved(windowId);
        });
      }

      if (chromeApi.windows && chromeApi.windows.onBoundsChanged) {
        chromeApi.windows.onBoundsChanged.addListener((win) => {
          handleWindowBoundsChanged(win);
        });
      }

      if (chromeApi.tabs && chromeApi.tabs.onRemoved) {
        chromeApi.tabs.onRemoved.addListener((tabId) => {
          handleTabRemoved(tabId);
        });
      }

      if (chromeApi.tabs && chromeApi.tabs.onAttached) {
        chromeApi.tabs.onAttached.addListener((tabId, attachInfo) => {
          handleTabAttached(tabId, attachInfo);
        });
      }

      if (chromeApi.action && chromeApi.action.onClicked) {
        chromeApi.action.onClicked.addListener((tab) => {
          handleActionClicked(tab);
        });
      }
    }

    return {
      registerListeners,
      dispatchMessage,
      handleOpenPopout,
      handleGetSession,
      handleUpdateSession,
      handleGetFrameContext,
      handlePopoutPlaybackUpdate,
      handleSubframeVideoReady,
      handleWindowRemoved,
      handleWindowBoundsChanged,
      handleTabAttached,
      handleTabRemoved,
      handleActionClicked
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createBackgroundController };
  } else if (typeof chrome !== 'undefined' && chrome && chrome.runtime) {
    const controller = createBackgroundController(chrome);
    controller.registerListeners();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
