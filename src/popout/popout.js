(function (root) {
  'use strict';

  const AUTO_IDLE_MS = 2800;

  function resolveDeps(injected) {
    if (injected) return injected;
    return root.__CVP__;
  }

  function initPopout(win, doc, chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, drag, playlist, session, messaging } = deps;
    const { MESSAGE_TYPES } = constants;

    const floatingBar = doc.getElementById('cvp-floating-bar');
    const selectEl = doc.getElementById('cvp-playlist-select');
    const playerFrame = doc.getElementById('cvp-player-frame');
    const nativeVideo = doc.getElementById('cvp-native-video');
    const emptyState = doc.getElementById('cvp-empty-state');
    const emptyMessage = doc.getElementById('cvp-empty-message');
    const statusEl = doc.getElementById('cvp-status');

    let currentSession = null;
    let pendingNativeSeekListener = null;
    let idleTimer = null;
    let selectOpen = false;
    let destroyed = false;
    let lastNativeSyncAt = 0;

    function announce(msg) {
      if (statusEl) {
        statusEl.textContent = msg;
      }
    }

    function clearIdleTimer() {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    }

    function wakeFloatingBar(autoIdle) {
      if (!floatingBar || floatingBar.hidden || destroyed) return;
      floatingBar.setAttribute('data-idle', 'false');
      clearIdleTimer();
      if (autoIdle !== false && !selectOpen && (!draggable || !draggable.isDragging())) {
        idleTimer = setTimeout(() => {
          if (!destroyed && !selectOpen && (!draggable || !draggable.isDragging())) {
            floatingBar.setAttribute('data-idle', 'true');
          }
        }, AUTO_IDLE_MS);
      }
    }

    const draggable =
      floatingBar && drag
        ? drag.attachDraggable({
            target: floatingBar,
            handle: floatingBar,
            win,
            getBounds: () => ({
              width: Number.isFinite(win.innerWidth) ? win.innerWidth : 960,
              height: Number.isFinite(win.innerHeight) ? win.innerHeight : 600,
              left: 0,
              top: 0
            }),
            ignoreSelector: 'select, option',
            onDragStart: () => {
              clearIdleTimer();
              floatingBar.setAttribute('data-idle', 'false');
            },
            onDragEnd: () => {
              wakeFloatingBar(true);
            }
          })
        : null;

    function renderPlaylistUI() {
      if (!currentSession) return;
      const items = currentSession.playlist || [];
      const total = items.length;

      if (floatingBar) {
        floatingBar.hidden = total <= 1;
      }

      if (selectEl) {
        selectEl.textContent = '';
        for (const item of items) {
          const opt = doc.createElement('option');
          opt.value = String(item.index);
          opt.textContent = playlist.formatPlaylistOptionLabel(item, total);
          selectEl.appendChild(opt);
        }
        selectEl.value = String(currentSession.activeIndex);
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
      }

      renderPlaylistUI();
      wakeFloatingBar(true);
    }

    function showEmptyState(message) {
      teardownNativeVideo();
      if (floatingBar) {
        floatingBar.hidden = true;
      }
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

    if (selectEl) {
      selectEl.addEventListener('focus', () => {
        selectOpen = true;
        wakeFloatingBar(false);
      });
      selectEl.addEventListener('blur', () => {
        selectOpen = false;
        wakeFloatingBar(true);
      });
      selectEl.addEventListener('change', () => {
        selectOpen = false;
        const idx = Number(selectEl.value);
        if (Number.isInteger(idx)) {
          navigateToIndex(idx);
        }
      });
    }

    const onBarEnter = () => wakeFloatingBar(true);
    const onBarFocusIn = () => wakeFloatingBar(false);
    const onBarFocusOut = () => wakeFloatingBar(true);
    if (floatingBar) {
      floatingBar.addEventListener('mouseenter', onBarEnter);
      floatingBar.addEventListener('focusin', onBarFocusIn);
      floatingBar.addEventListener('focusout', onBarFocusOut);
    }

    function syncNativePlayback(force) {
      if (!currentSession || !nativeVideo || nativeVideo.hidden || pendingNativeSeekListener) return;
      const now = Date.now();
      if (!force && now - lastNativeSyncAt < 1200) return;
      lastNativeSyncAt = now;
      const patch = {
        currentTime: Number.isFinite(nativeVideo.currentTime) ? nativeVideo.currentTime : 0,
        wasPlaying: !nativeVideo.paused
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

    async function loadSession() {
      const params = new URLSearchParams(win.location.search || '');
      const sessionId = params.get('session');
      if (!sessionId) {
        showEmptyState('Open any Canvas lecture video and click ⧉ Pop Out on the player overlay to launch it here.');
        return;
      }

      const response = await messaging.sendRuntimeMessage(
        { type: MESSAGE_TYPES.GET_SESSION, sessionId },
        chromeApi
      );

      if (!response || !response.ok || !response.session) {
        showEmptyState('This pop-out session has expired. Return to your Canvas tab and click ⧉ Pop Out again.');
        return;
      }

      currentSession = response.session;
      loadActiveItem(true);
    }

    const ready = loadSession();

    function destroy() {
      destroyed = true;
      clearIdleTimer();
      if (draggable) draggable.destroy();
      teardownNativeVideo();
      if (floatingBar) {
        floatingBar.removeEventListener('mouseenter', onBarEnter);
        floatingBar.removeEventListener('focusin', onBarFocusIn);
        floatingBar.removeEventListener('focusout', onBarFocusOut);
      }
      if (nativeVideo) {
        nativeVideo.removeEventListener('timeupdate', onNativeTimeUpdate);
        nativeVideo.removeEventListener('pause', onNativeStateSync);
        nativeVideo.removeEventListener('seeked', onNativeStateSync);
      }
      win.removeEventListener('pagehide', onPageHide);
    }

    return {
      ready,
      getSession: () => currentSession,
      navigateToIndex,
      destroy
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { initPopout };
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
