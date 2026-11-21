(function (root) {
  'use strict';

  const AUTO_HIDE_MS = 2800;

  function resolveDeps(injected) {
    if (injected) return injected;
    return root.__CVP__;
  }

  function wireToolbarKeyboard(toolbarEl) {
    const supportsFocusgroup =
      typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;
    if (supportsFocusgroup || !toolbarEl) return () => {};

    function getItems() {
      return Array.from(toolbarEl.querySelectorAll('button:not([hidden]), select:not([hidden])'));
    }

    function initTabIndexes() {
      const items = getItems();
      const hasZero = items.some((el) => el.tabIndex === 0);
      items.forEach((el, idx) => {
        el.tabIndex = hasZero ? (el.tabIndex === 0 ? 0 : -1) : idx === 0 ? 0 : -1;
      });
    }

    initTabIndexes();

    function onFocusIn(event) {
      const items = getItems();
      if (!items.includes(event.target)) return;
      items.forEach((el) => {
        el.tabIndex = el === event.target ? 0 : -1;
      });
    }

    function onKeyDown(event) {
      if (event.target && String(event.target.tagName || '').toUpperCase() === 'SELECT') {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Home' || event.key === 'End') {
          return;
        }
      }
      const items = getItems();
      const idx = items.indexOf(event.target);
      if (idx === -1) return;

      const isRtl =
        typeof getComputedStyle === 'function' &&
        getComputedStyle(toolbarEl).direction === 'rtl';

      let nextIdx = -1;
      if (event.key === 'ArrowRight') {
        nextIdx = (idx + (isRtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (idx + (isRtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      } else {
        return;
      }

      event.preventDefault();
      const target = items[nextIdx];
      items.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1;
      });
      target.focus();
    }

    toolbarEl.addEventListener('focusin', onFocusIn);
    toolbarEl.addEventListener('keydown', onKeyDown);
    return () => {
      toolbarEl.removeEventListener('focusin', onFocusIn);
      toolbarEl.removeEventListener('keydown', onKeyDown);
    };
  }

  function initPopout(win, doc, chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, speed, playlist, session, messaging } = deps;
    const { MESSAGE_TYPES, STORAGE_KEYS } = constants;

    const hoverZone = doc.getElementById('cvp-hover-zone');
    const topbar = doc.getElementById('cvp-topbar');
    const toolbar = doc.getElementById('cvp-toolbar');
    const prevBtn = doc.getElementById('cvp-prev-btn');
    const nextBtn = doc.getElementById('cvp-next-btn');
    const selectEl = doc.getElementById('cvp-playlist-select');
    const speedDownBtn = doc.getElementById('cvp-speed-down');
    const speedUpBtn = doc.getElementById('cvp-speed-up');
    const speedBadge = doc.getElementById('cvp-speed-badge');
    const presetButtons = Array.from(doc.querySelectorAll('.cvp-speed-preset'));
    const ccBtn = doc.getElementById('cvp-cc-btn');
    const playerFrame = doc.getElementById('cvp-player-frame');
    const nativeVideo = doc.getElementById('cvp-native-video');
    const emptyState = doc.getElementById('cvp-empty-state');
    const emptyMessage = doc.getElementById('cvp-empty-message');
    const statusEl = doc.getElementById('cvp-status');

    let currentSession = null;
    let currentRate = constants.DEFAULT_SPEED;
    let nativeSpeedCtrl = null;
    let pendingNativeSeekListener = null;
    let hideTimer = null;
    let selectOpen = false;
    let destroyed = false;
    let lastNativeSyncAt = 0;

    function announce(msg) {
      if (statusEl) {
        statusEl.textContent = msg;
      }
    }

    function showTopbar(autoHide) {
      if (!topbar || destroyed) return;
      topbar.setAttribute('data-visible', 'true');
      if (hideTimer !== null) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      if (autoHide !== false && !selectOpen) {
        hideTimer = setTimeout(() => {
          if (!destroyed && !selectOpen) {
            topbar.setAttribute('data-visible', 'false');
          }
        }, AUTO_HIDE_MS);
      }
    }

    function renderSpeedUI(rate) {
      currentRate = speed.clampSpeed(rate);
      let matchedPreset = false;

      for (const btn of presetButtons) {
        const btnRate = Number(btn.getAttribute('data-speed'));
        const active = Math.abs(btnRate - currentRate) < 0.001;
        btn.setAttribute('aria-pressed', String(active));
        if (active) matchedPreset = true;
      }

      if (speedBadge) {
        if (!matchedPreset) {
          speedBadge.textContent = speed.formatSpeed(currentRate);
          speedBadge.hidden = false;
        } else {
          speedBadge.hidden = true;
        }
      }

      if (speedDownBtn) {
        speedDownBtn.setAttribute('aria-disabled', String(currentRate <= speed.MIN_SPEED + 0.001));
      }
      if (speedUpBtn) {
        speedUpBtn.setAttribute('aria-disabled', String(currentRate >= speed.MAX_SPEED - 0.001));
      }
    }

    function renderCaptionsUI(hasCaptions, enabled) {
      if (!ccBtn) return;
      ccBtn.setAttribute('aria-pressed', String(Boolean(enabled)));
      ccBtn.setAttribute('aria-disabled', String(!hasCaptions));
      ccBtn.title = hasCaptions
        ? enabled
          ? 'Turn closed captions off'
          : 'Turn closed captions on'
        : 'Closed captions toggle (controls native tracks when available)';
    }

    function renderPlaylistUI() {
      if (!currentSession || !selectEl) return;
      const items = currentSession.playlist || [];
      const total = items.length;

      selectEl.textContent = '';
      for (const item of items) {
        const opt = doc.createElement('option');
        opt.value = String(item.index);
        opt.textContent = playlist.formatPlaylistOptionLabel(item, total);
        selectEl.appendChild(opt);
      }

      selectEl.value = String(currentSession.activeIndex);

      if (prevBtn) {
        prevBtn.setAttribute('aria-disabled', String(!session.canStepBack(currentSession)));
      }
      if (nextBtn) {
        nextBtn.setAttribute('aria-disabled', String(!session.canStepNext(currentSession)));
      }

      const active = session.getActiveItem(currentSession);
      if (active) {
        doc.title = `${active.title} — Canvas Video Pop-Out`;
      }
    }

    function teardownNativeVideo() {
      if (nativeVideo && pendingNativeSeekListener) {
        nativeVideo.removeEventListener('loadedmetadata', pendingNativeSeekListener);
        pendingNativeSeekListener = null;
      }
      if (nativeSpeedCtrl) {
        nativeSpeedCtrl.destroy();
        nativeSpeedCtrl = null;
      }
      if (nativeVideo) {
        nativeVideo.hidden = true;
        try {
          nativeVideo.pause();
        } catch {
          // Ignore pause errors.
        }
        nativeVideo.removeAttribute('src');
        nativeVideo.textContent = '';
      }
    }

    function mountNativeVideo(item, seedTime, shouldAutoPlay) {
      if (playerFrame) {
        playerFrame.hidden = true;
        playerFrame.removeAttribute('src');
      }
      teardownNativeVideo();
      if (!nativeVideo) return;
      lastNativeSyncAt = 0;

      nativeVideo.src = item.src;
      if (Array.isArray(item.tracks)) {
        for (const t of item.tracks) {
          const trackEl = doc.createElement('track');
          trackEl.setAttribute('src', t.src);
          trackEl.setAttribute('kind', t.kind || 'subtitles');
          if (t.srclang) trackEl.setAttribute('srclang', t.srclang);
          if (t.label) trackEl.setAttribute('label', t.label);
          if (t.default) trackEl.setAttribute('default', '');
          nativeVideo.appendChild(trackEl);
        }
      }

      nativeVideo.hidden = false;
      nativeSpeedCtrl = speed.createSpeedController({
        video: nativeVideo,
        initialRate: currentRate,
        onRatePersist: (rate) => {
          applySpeed(rate);
        },
        onRateApplied: (rate) => {
          renderSpeedUI(rate);
        }
      });

      const hasTracks = Array.isArray(item.tracks) && item.tracks.length > 0;
      const defaultEnabled = hasTracks && item.tracks.some((t) => t.default);
      renderCaptionsUI(hasTracks, defaultEnabled);

      if (seedTime > 0 || shouldAutoPlay) {
        const applySeek = async () => {
          pendingNativeSeekListener = null;
          if (seedTime > 0) {
            try {
              nativeVideo.currentTime = seedTime;
            } catch {
              // Ignore seek errors.
            }
          }
          if (shouldAutoPlay && typeof nativeVideo.play === 'function') {
            try {
              await nativeVideo.play();
            } catch {
              // Autoplay may be blocked without gesture.
            }
          }
        };

        if (nativeVideo.readyState >= 1) {
          applySeek();
        } else {
          pendingNativeSeekListener = applySeek;
          nativeVideo.addEventListener('loadedmetadata', applySeek, { once: true });
        }
      }
    }

    function loadActiveItem(seedInitialTime) {
      if (!currentSession) return;
      const item = session.getActiveItem(currentSession);
      if (!item) {
        showEmptyState('No playable videos were found for this Canvas session.');
        return;
      }

      if (emptyState) emptyState.hidden = true;

      if (item.type === 'video') {
        const seedTime = seedInitialTime ? currentSession.currentTime || 0 : 0;
        const autoPlay = Boolean(seedInitialTime && currentSession.wasPlaying);
        mountNativeVideo(item, seedTime, autoPlay);
      } else {
        teardownNativeVideo();
        if (playerFrame) {
          playerFrame.hidden = false;
          playerFrame.title = item.title || 'Canvas lecture video player';
          playerFrame.src = item.src;
        }
        renderCaptionsUI(Boolean(currentSession.hasCaptions), Boolean(currentSession.captionsEnabled));
      }

      renderPlaylistUI();
      showTopbar(true);
    }

    function showEmptyState(message) {
      teardownNativeVideo();
      if (playerFrame) {
        playerFrame.hidden = true;
        playerFrame.removeAttribute('src');
      }
      if (emptyMessage && message) {
        emptyMessage.textContent = message;
      }
      if (emptyState) {
        emptyState.hidden = false;
      }
      showTopbar(false);
    }

    async function navigateToIndex(nextIndex) {
      if (!currentSession) return;
      const updated = session.navigateSession(currentSession, nextIndex);
      if (updated === currentSession) return;

      currentSession = updated;
      await messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.UPDATE_SESSION,
          sessionId: currentSession.sessionId,
          activeIndex: currentSession.activeIndex
        },
        chromeApi
      );

      loadActiveItem(false);
      const item = session.getActiveItem(currentSession);
      if (item) {
        announce(`Loaded ${item.index + 1} of ${currentSession.playlist.length}: ${item.title}`);
      }
    }

    async function applySpeed(nextRate) {
      const clamped = speed.clampSpeed(nextRate);
      renderSpeedUI(clamped);
      if (nativeSpeedCtrl) {
        nativeSpeedCtrl.syncExternalSpeed(clamped);
      }

      await messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.BROADCAST_SPEED_TO_TAB,
          sessionId: currentSession ? currentSession.sessionId : null,
          playbackRate: clamped
        },
        chromeApi
      );

      announce(`Playback speed ${speed.formatSpeed(clamped)}`);
    }

    async function handleToggleCaptions() {
      if (nativeVideo && !nativeVideo.hidden && nativeVideo.textTracks) {
        const tracks = Array.from(nativeVideo.textTracks).filter(
          (t) => !t.kind || t.kind === 'captions' || t.kind === 'subtitles'
        );
        if (tracks.length === 0) {
          announce('No caption tracks available');
          return;
        }
        const showing = tracks.some((t) => t.mode === 'showing');
        const nextEnabled = !showing;
        tracks.forEach((t, idx) => {
          t.mode = nextEnabled && idx === 0 ? 'showing' : 'disabled';
        });
        renderCaptionsUI(true, nextEnabled);
        announce(nextEnabled ? 'Captions on' : 'Captions off');
        return;
      }

      const response = await messaging.sendRuntimeMessage(
        { type: MESSAGE_TYPES.TOGGLE_CAPTIONS },
        chromeApi
      );
      if (response && response.ok) {
        renderCaptionsUI(Boolean(response.hasCaptions), Boolean(response.captionsEnabled));
        announce(response.captionsEnabled ? 'Captions on' : 'Captions off');
      } else {
        announce('Use the player caption button for this video');
      }
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        showTopbar(true);
        if (prevBtn.getAttribute('aria-disabled') === 'true' || !currentSession) return;
        navigateToIndex(currentSession.activeIndex - 1);
      });
    }

    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        showTopbar(true);
        if (nextBtn.getAttribute('aria-disabled') === 'true' || !currentSession) return;
        navigateToIndex(currentSession.activeIndex + 1);
      });
    }

    if (selectEl) {
      selectEl.addEventListener('focus', () => {
        selectOpen = true;
        showTopbar(false);
      });
      selectEl.addEventListener('blur', () => {
        selectOpen = false;
        showTopbar(true);
      });
      selectEl.addEventListener('change', () => {
        selectOpen = false;
        const idx = Number(selectEl.value);
        if (Number.isInteger(idx)) {
          navigateToIndex(idx);
        }
      });
    }

    if (speedDownBtn) {
      speedDownBtn.addEventListener('click', () => {
        showTopbar(true);
        if (speedDownBtn.getAttribute('aria-disabled') === 'true') return;
        applySpeed(speed.stepSpeed(currentRate, -speed.SPEED_STEP));
      });
    }

    if (speedUpBtn) {
      speedUpBtn.addEventListener('click', () => {
        showTopbar(true);
        if (speedUpBtn.getAttribute('aria-disabled') === 'true') return;
        applySpeed(speed.stepSpeed(currentRate, speed.SPEED_STEP));
      });
    }

    for (const btn of presetButtons) {
      btn.addEventListener('click', () => {
        showTopbar(true);
        const rate = Number(btn.getAttribute('data-speed'));
        applySpeed(rate);
      });
    }

    if (ccBtn) {
      ccBtn.addEventListener('click', () => {
        showTopbar(true);
        handleToggleCaptions();
      });
    }

    const onReveal = () => showTopbar(true);
    if (hoverZone) hoverZone.addEventListener('mouseenter', onReveal);
    if (topbar) {
      topbar.addEventListener('mouseenter', onReveal);
      topbar.addEventListener('focusin', () => showTopbar(false));
      topbar.addEventListener('focusout', () => showTopbar(true));
    }

    function onGlobalKeyDown(event) {
      const tag = event.target && String(event.target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (event.altKey && event.key === 'ArrowLeft' && currentSession && session.canStepBack(currentSession)) {
        event.preventDefault();
        navigateToIndex(currentSession.activeIndex - 1);
      } else if (event.altKey && event.key === 'ArrowRight' && currentSession && session.canStepNext(currentSession)) {
        event.preventDefault();
        navigateToIndex(currentSession.activeIndex + 1);
      } else if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key === '[') {
        event.preventDefault();
        applySpeed(speed.stepSpeed(currentRate, -speed.SPEED_STEP));
      } else if (!event.altKey && !event.ctrlKey && !event.metaKey && event.key === ']') {
        event.preventDefault();
        applySpeed(speed.stepSpeed(currentRate, speed.SPEED_STEP));
      }
    }
    doc.addEventListener('keydown', onGlobalKeyDown);

    function syncNativePlayback(force) {
      if (!currentSession || !nativeVideo || nativeVideo.hidden || pendingNativeSeekListener) return;
      const now = Date.now();
      if (!force && now - lastNativeSyncAt < 1200) return;
      lastNativeSyncAt = now;
      const patch = {
        currentTime: Number.isFinite(nativeVideo.currentTime) ? nativeVideo.currentTime : 0,
        wasPlaying: !nativeVideo.paused,
        playbackRate: currentRate
      };
      currentSession = session.updateSessionPlayback(currentSession, patch);
      messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.UPDATE_SESSION,
          sessionId: currentSession.sessionId,
          patch
        },
        chromeApi
      );
    }

    function onNativeTimeUpdate() {
      if (!currentSession || !nativeVideo || nativeVideo.hidden) return;
      currentSession = session.updateSessionPlayback(currentSession, {
        currentTime: nativeVideo.currentTime,
        wasPlaying: !nativeVideo.paused
      });
      syncNativePlayback(false);
    }

    function onNativeStateSync() {
      syncNativePlayback(true);
    }

    if (nativeVideo) {
      nativeVideo.addEventListener('timeupdate', onNativeTimeUpdate);
      nativeVideo.addEventListener('pause', onNativeStateSync);
      nativeVideo.addEventListener('seeked', onNativeStateSync);
    }

    function onPageHide() {
      syncNativePlayback(true);
    }
    win.addEventListener('pagehide', onPageHide);

    function onRuntimeMessage(message) {
      if (!message || typeof message.type !== 'string') return;
      if (message.type === MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE) {
        if (currentSession && (!message.sessionId || message.sessionId === currentSession.sessionId)) {
          currentSession = session.updateSessionPlayback(currentSession, {
            currentTime: message.currentTime,
            hasCaptions: message.hasCaptions,
            captionsEnabled: message.captionsEnabled
          });
          renderCaptionsUI(Boolean(message.hasCaptions), Boolean(message.captionsEnabled));
        }
      } else if (message.type === MESSAGE_TYPES.SET_SPEED) {
        renderSpeedUI(message.playbackRate);
        if (nativeSpeedCtrl) nativeSpeedCtrl.syncExternalSpeed(message.playbackRate);
      }
    }

    function onStorageChanged(changes, areaName) {
      if (areaName !== 'local') return;
      const rateChange = changes && changes[STORAGE_KEYS.PLAYBACK_RATE];
      if (rateChange && rateChange.newValue !== undefined) {
        renderSpeedUI(rateChange.newValue);
        if (nativeSpeedCtrl) nativeSpeedCtrl.syncExternalSpeed(rateChange.newValue);
      }
    }

    if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
      chromeApi.runtime.onMessage.addListener(onRuntimeMessage);
    }
    if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
      chromeApi.storage.onChanged.addListener(onStorageChanged);
    }

    const teardownKeyboard = wireToolbarKeyboard(toolbar);

    async function loadSession() {
      const params = new URLSearchParams(win.location.search || '');
      const sessionId = params.get('session');
      if (!sessionId) {
        renderSpeedUI(constants.DEFAULT_SPEED);
        showEmptyState('Open any Canvas lecture video and click ⧉ Pop Out on the player overlay to launch it here.');
        return;
      }

      const response = await messaging.sendRuntimeMessage(
        { type: MESSAGE_TYPES.GET_SESSION, sessionId },
        chromeApi
      );

      if (!response || !response.ok || !response.session) {
        renderSpeedUI(constants.DEFAULT_SPEED);
        showEmptyState('This pop-out session has expired. Return to your Canvas tab and click ⧉ Pop Out again.');
        return;
      }

      currentSession = response.session;
      renderSpeedUI(currentSession.playbackRate);
      loadActiveItem(true);
    }

    const ready = loadSession();

    function destroy() {
      destroyed = true;
      if (hideTimer !== null) clearTimeout(hideTimer);
      teardownKeyboard();
      teardownNativeVideo();
      if (nativeVideo) {
        nativeVideo.removeEventListener('timeupdate', onNativeTimeUpdate);
        nativeVideo.removeEventListener('pause', onNativeStateSync);
        nativeVideo.removeEventListener('seeked', onNativeStateSync);
      }
      doc.removeEventListener('keydown', onGlobalKeyDown);
      win.removeEventListener('pagehide', onPageHide);
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
        chromeApi.runtime.onMessage.removeListener(onRuntimeMessage);
      }
      if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
        chromeApi.storage.onChanged.removeListener(onStorageChanged);
      }
    }

    return {
      ready,
      getSession: () => currentSession,
      getRate: () => currentRate,
      navigateToIndex,
      applySpeed,
      handleToggleCaptions,
      destroy
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { initPopout, wireToolbarKeyboard };
  } else if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        initPopout(window, document, typeof chrome !== 'undefined' ? chrome : null);
      });
    } else {
      initPopout(window, document, typeof chrome !== 'undefined' ? chrome : null);
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
