(function (root) {
  'use strict';

  if (typeof importScripts === 'function') {
    importScripts(
      'src/lib/constants.js',
      'src/lib/url.js',
      'src/lib/speed.js',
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
        speed: require('./src/lib/speed.js'),
        playlist: require('./src/lib/playlist.js'),
        session: require('./src/lib/session.js'),
        messaging: require('./src/lib/messaging.js')
      };
    }
    return root.__CVP__;
  }

  function createBackgroundController(chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, speed, playlist, session, messaging } = deps;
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

    async function getPreferredRate() {
      const data = await messaging.storageGet(localArea(), [STORAGE_KEYS.PLAYBACK_RATE]);
      return speed.clampSpeed(data[STORAGE_KEYS.PLAYBACK_RATE]);
    }

    async function setPreferredRate(rate) {
      const clamped = speed.clampSpeed(rate);
      await messaging.storageSet(localArea(), { [STORAGE_KEYS.PLAYBACK_RATE]: clamped });
      return clamped;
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
    const DNR_POPOUT_RULE_BASE = 10000;

    function getPopoutDnrRuleId(tabId) {
      return DNR_POPOUT_RULE_BASE + tabId;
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

    async function ensurePopoutDnrRule(tabId) {
      if (!Number.isInteger(tabId) || tabId <= 0) return false;
      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (!dnr || typeof dnr.updateSessionRules !== 'function') return false;
      const rule = buildPopoutDnrRule(tabId);
      try {
        await dnr.updateSessionRules({
          removeRuleIds: [rule.id],
          addRules: [rule]
        });
        return true;
      } catch {
        return false;
      }
    }

    async function removePopoutDnrRule(tabId) {
      if (!Number.isInteger(tabId) || tabId <= 0) return false;
      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (!dnr || typeof dnr.updateSessionRules !== 'function') return false;
      const ruleId = getPopoutDnrRuleId(tabId);
      try {
        await dnr.updateSessionRules({
          removeRuleIds: [ruleId]
        });
        return true;
      } catch {
        return false;
      }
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

      const preferredRate =
        message.playbackRate !== undefined
          ? await setPreferredRate(message.playbackRate)
          : await getPreferredRate();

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
        wasPlaying: Boolean(message.wasPlaying),
        playbackRate: preferredRate,
        hasCaptions: Boolean(message.hasCaptions),
        captionsEnabled: Boolean(message.captionsEnabled)
      });

      const popoutUrl = chromeApi.runtime.getURL(
        `src/popout/popout.html?session=${encodeURIComponent(newSession.sessionId)}`
      );

      const { sessions, windowMap } = await readSessions();

      // Reuse an existing pop-out window for the same source tab if still open.
      let existingWinId = null;
      let previousPopoutTabId = null;
      if (sourceTabId !== null) {
        for (const [winIdStr, sessId] of Object.entries(windowMap)) {
          const existing = sessions[sessId];
          if (existing && existing.sourceTabId === sourceTabId) {
            existingWinId = Number(winIdStr);
            if (Number.isInteger(existing.popoutTabId) && existing.popoutTabId > 0) {
              previousPopoutTabId = existing.popoutTabId;
            }
            delete sessions[sessId];
            delete windowMap[winIdStr];
            break;
          }
        }
      }

      sessions[newSession.sessionId] = newSession;
      await writeSessions(sessions, windowMap);

      let createdWindow = null;
      if (existingWinId !== null && chromeApi.windows && typeof chromeApi.windows.get === 'function') {
        try {
          const existingWin = await chromeApi.windows.get(existingWinId, { populate: true });
          const targetTab = existingWin && Array.isArray(existingWin.tabs) && existingWin.tabs[0];
          if (targetTab && Number.isInteger(targetTab.id)) {
            await ensurePopoutDnrRule(targetTab.id);
            await chromeApi.tabs.update(targetTab.id, { url: popoutUrl, active: true });
            await chromeApi.windows.update(existingWin.id, { focused: true });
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
        createdWindow && Array.isArray(createdWindow.tabs) && createdWindow.tabs[0] && Number.isInteger(createdWindow.tabs[0].id)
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
      persisted.popoutWindowId = popoutWindowId;
      persisted.popoutTabId = popoutTabId;
      latest.sessions[newSession.sessionId] = persisted;
      if (popoutWindowId !== null) {
        latest.windowMap[String(popoutWindowId)] = newSession.sessionId;
      }
      await writeSessions(latest.sessions, latest.windowMap);

      return {
        ok: true,
        sessionId: newSession.sessionId,
        windowId: popoutWindowId,
        tabId: popoutTabId
      };
    }

    async function handleGetSession(message, sender) {
      const sessionId = message && message.sessionId;
      if (!sessionId) return { ok: false, error: 'Missing sessionId' };
      const { sessions, windowMap } = await readSessions();
      const record = sessions[sessionId];
      if (!record) return { ok: false, error: 'Session not found' };

      // Ensure popoutTabId/popoutWindowId are recorded if windows.create omitted tabs array.
      let changed = false;
      if (sender && sender.tab) {
        if (record.popoutTabId === null && Number.isInteger(sender.tab.id)) {
          record.popoutTabId = sender.tab.id;
          changed = true;
        }
        if (record.popoutWindowId === null && Number.isInteger(sender.tab.windowId)) {
          record.popoutWindowId = sender.tab.windowId;
          windowMap[String(sender.tab.windowId)] = sessionId;
          changed = true;
        }
      }
      const latestRate = await getPreferredRate();
      if (record.playbackRate !== latestRate) {
        record.playbackRate = latestRate;
        changed = true;
      }
      if (changed) {
        sessions[sessionId] = record;
        await writeSessions(sessions, windowMap);
      }

      const popoutTabId =
        sender && sender.tab && Number.isInteger(sender.tab.id)
          ? sender.tab.id
          : record.popoutTabId;
      if (Number.isInteger(popoutTabId) && popoutTabId > 0) {
        await ensurePopoutDnrRule(popoutTabId);
      }

      return { ok: true, session: record };
    }

    async function handleUpdateSession(message) {
      const sessionId = message && message.sessionId;
      if (!sessionId) return { ok: false };
      const { sessions, windowMap } = await readSessions();
      let record = sessions[sessionId];
      if (!record) return { ok: false };

      if (Number.isInteger(message.activeIndex)) {
        record = session.navigateSession(record, message.activeIndex);
      }
      if (message.patch && typeof message.patch === 'object') {
        record = session.updateSessionPlayback(record, message.patch);
      }
      sessions[sessionId] = record;
      await writeSessions(sessions, windowMap);
      return { ok: true, session: record };
    }

    async function handleBroadcastSpeedToTab(message, sender) {
      const rate = await setPreferredRate(message.playbackRate);
      const tabId =
        Number.isInteger(message.tabId)
          ? message.tabId
          : sender && sender.tab && Number.isInteger(sender.tab.id)
            ? sender.tab.id
            : null;

      if (tabId !== null) {
        await messaging.sendTabMessage(
          tabId,
          { type: MESSAGE_TYPES.SET_SPEED, playbackRate: rate },
          undefined,
          chromeApi
        );
      }

      if (message.sessionId) {
        const { sessions, windowMap } = await readSessions();
        const record = sessions[message.sessionId];
        if (record) {
          sessions[message.sessionId] = session.updateSessionPlayback(record, { playbackRate: rate });
          await writeSessions(sessions, windowMap);
          if (record.sourceTabId !== null && record.sourceTabId !== tabId) {
            await messaging.sendTabMessage(
              record.sourceTabId,
              { type: MESSAGE_TYPES.SET_SPEED, playbackRate: rate },
              undefined,
              chromeApi
            );
          }
        }
      }

      return { ok: true, playbackRate: rate };
    }

    async function handleToggleCaptions(message, sender) {
      const tabId =
        Number.isInteger(message.tabId)
          ? message.tabId
          : sender && sender.tab && Number.isInteger(sender.tab.id)
            ? sender.tab.id
            : null;
      if (tabId === null) return { ok: false };

      const result = await messaging.sendTabMessage(
        tabId,
        { type: MESSAGE_TYPES.TOGGLE_CAPTIONS, enabled: message.enabled },
        undefined,
        chromeApi
      );
      return result || { ok: false };
    }

    async function handleGetFrameContext(sender) {
      const tabId = sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
      const preferredRate = await getPreferredRate();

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
            playbackRate: preferredRate,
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
        playbackRate: preferredRate,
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
        hasCaptions: message.hasCaptions,
        captionsEnabled: message.captionsEnabled,
        initialTimeConsumed: true
      });
      sessions[record.sessionId] = updated;
      await writeSessions(sessions, windowMap);

      // Notify the popout top frame (frameId 0) of live caption/time metadata.
      if (record.popoutTabId !== null) {
        await messaging.sendTabMessage(
          record.popoutTabId,
          {
            type: MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE,
            sessionId: record.sessionId,
            currentTime: updated.currentTime,
            hasCaptions: updated.hasCaptions,
            captionsEnabled: updated.captionsEnabled
          },
          { frameId: 0 },
          chromeApi
        );
      }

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
      if (!sessionId) return;

      const record = sessions[sessionId];
      delete windowMap[key];
      delete sessions[sessionId];
      await writeSessions(sessions, windowMap);

      if (record && Number.isInteger(record.popoutTabId) && record.popoutTabId > 0) {
        await removePopoutDnrRule(record.popoutTabId);
      }

      if (!record || record.sourceTabId === null) return;
      const activeItem = session.getActiveItem(record);
      const preferredRate = await getPreferredRate();

      await messaging.sendTabMessage(
        record.sourceTabId,
        {
          type: MESSAGE_TYPES.RESTORE_FROM_POPOUT,
          activeSrc: activeItem ? activeItem.src : '',
          currentTime: record.currentTime || 0,
          playbackRate: preferredRate
        },
        undefined,
        chromeApi
      );
    }

    async function handleWindowBoundsChanged(win) {
      if (!win || !Number.isInteger(win.id)) return;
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

      const dnr = chromeApi && chromeApi.declarativeNetRequest;
      if (dnr && typeof dnr.getSessionRules === 'function') {
        try {
          const rules = await dnr.getSessionRules();
          const ruleId = getPopoutDnrRuleId(tabId);
          if (Array.isArray(rules) && rules.some((r) => r && r.id === ruleId)) {
            await removePopoutDnrRule(tabId);
          }
          return;
        } catch {
          // Fall back to session lookup below.
        }
      }

      const existing = await findSessionByPopoutTab(tabId);
      if (existing) {
        await removePopoutDnrRule(tabId);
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
          return handleUpdateSession(message);
        case MESSAGE_TYPES.BROADCAST_SPEED_TO_TAB:
          return handleBroadcastSpeedToTab(message, sender);
        case MESSAGE_TYPES.TOGGLE_CAPTIONS:
          return handleToggleCaptions(message, sender);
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
      handleBroadcastSpeedToTab,
      handleToggleCaptions,
      handleGetFrameContext,
      handlePopoutPlaybackUpdate,
      handleSubframeVideoReady,
      handleWindowRemoved,
      handleWindowBoundsChanged,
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
