(function (root) {
  'use strict';

  const AUTO_IDLE_MS = 2800;
  const HINT_FIRST_CORNER = 'Click first corner of the video · Esc to cancel';
  const HINT_SECOND_CORNER = 'Move to opposite corner and click to crop · Esc to cancel';

  function resolveDeps(injected) {
    if (injected) return injected;
    return root.__CVP__;
  }

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    if (typeof target.getAttribute === 'function') {
      const ce = target.getAttribute('contenteditable');
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    }
    return false;
  }

  function clampToRange(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function initPopout(win, doc, chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, drag, playlist, session, messaging } = deps;
    const cropLib = deps.crop || (root.__CVP__ && root.__CVP__.crop) || null;
    const { MESSAGE_TYPES } = constants;

    const floatingBar = doc.getElementById('cvp-floating-bar');
    const selectEl = doc.getElementById('cvp-playlist-select');
    const cropBtn = doc.getElementById('cvp-crop-btn');
    const cropResetBtn = doc.getElementById('cvp-crop-reset-btn');
    const cropOverlay = doc.getElementById('cvp-crop-overlay');
    const cropHint = doc.getElementById('cvp-crop-hint');
    const cropBox = doc.getElementById('cvp-crop-box');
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

    let activeCrop = null;
    let suspendedCrop = null;
    let cropSelecting = false;
    let cropAnchor = null;
    let cropResizeBound = false;
    let cropPointerMoveBound = false;
    let preCropWindowBounds = null;
    let preCropWindowId = null;
    let windowBoundsOpSeq = 0;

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
      if (autoIdle !== false && !selectOpen && !cropSelecting && (!draggable || !draggable.isDragging())) {
        idleTimer = setTimeout(() => {
          if (!destroyed && !selectOpen && !cropSelecting && (!draggable || !draggable.isDragging())) {
            floatingBar.setAttribute('data-idle', 'true');
          }
        }, AUTO_IDLE_MS);
      }
    }

    function getViewport() {
      return {
        width:
          Number.isFinite(win.innerWidth) && win.innerWidth > 0
            ? win.innerWidth
            : constants.DEFAULT_POPOUT_WIDTH,
        height:
          Number.isFinite(win.innerHeight) && win.innerHeight > 0
            ? win.innerHeight
            : constants.DEFAULT_POPOUT_HEIGHT
      };
    }

    function getActiveMediaElement() {
      if (nativeVideo && !nativeVideo.hidden) return nativeVideo;
      if (playerFrame && !playerFrame.hidden) return playerFrame;
      return null;
    }

    function clearMediaCropStyles(el) {
      if (!el) return;
      if (el.style) {
        el.style.position = '';
        el.style.top = '';
        el.style.left = '';
        el.style.width = '';
        el.style.height = '';
        el.style.maxWidth = '';
        el.style.maxHeight = '';
        el.style.transformOrigin = '';
        el.style.transform = '';
        el.style.clipPath = '';
      }
      if (typeof el.removeAttribute === 'function') {
        el.removeAttribute('data-cropped');
      }
    }

    function applyCropStyles(el, cropRect) {
      if (!el || !el.style || !cropRect || !cropLib) return false;
      const computed = cropLib.computeCropTransform(cropRect, getViewport());
      if (!computed) return false;

      el.style.position = 'absolute';
      el.style.top = '0';
      el.style.left = '0';
      el.style.width = `${computed.baseWidth}px`;
      el.style.height = `${computed.baseHeight}px`;
      el.style.maxWidth = 'none';
      el.style.maxHeight = 'none';
      el.style.transformOrigin = '0 0';
      el.style.transform = computed.transform;
      el.style.clipPath = computed.clipPath;
      if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-cropped', 'true');
      }
      return true;
    }

    function onCropResize() {
      if (destroyed || !activeCrop) return;
      const mediaEl = getActiveMediaElement();
      if (mediaEl) {
        applyCropStyles(mediaEl, activeCrop);
      }
    }

    function bindCropResize() {
      if (cropResizeBound || !win || typeof win.addEventListener !== 'function') return;
      win.addEventListener('resize', onCropResize, { passive: true });
      cropResizeBound = true;
    }

    function unbindCropResize() {
      if (!cropResizeBound || !win || typeof win.removeEventListener !== 'function') return;
      win.removeEventListener('resize', onCropResize);
      cropResizeBound = false;
    }

    function syncCropControls() {
      if (cropBtn) {
        cropBtn.textContent = cropSelecting ? 'Cancel' : 'Crop';
        cropBtn.setAttribute('aria-pressed', cropSelecting ? 'true' : 'false');
        cropBtn.title = cropSelecting ? 'Cancel crop selection (Esc)' : 'Crop video region (C)';
      }
      if (cropResetBtn) {
        cropResetBtn.hidden = !(activeCrop || suspendedCrop);
      }
    }

    function updateSelectionBox(clientX, clientY) {
      if (!cropSelecting || !cropAnchor || !cropBox) return;
      const vp = getViewport();
      const x = clampToRange(clientX, 0, vp.width);
      const y = clampToRange(clientY, 0, vp.height);
      const left = Math.min(cropAnchor.x, x);
      const top = Math.min(cropAnchor.y, y);
      const width = Math.abs(x - cropAnchor.x);
      const height = Math.abs(y - cropAnchor.y);

      cropBox.style.left = `${left}px`;
      cropBox.style.top = `${top}px`;
      cropBox.style.width = `${width}px`;
      cropBox.style.height = `${height}px`;
      cropBox.hidden = false;
    }

    function onCropPointerMove(event) {
      if (destroyed || !cropSelecting || !cropAnchor) return;
      updateSelectionBox(event.clientX, event.clientY);
    }

    function bindCropPointerMove() {
      if (cropPointerMoveBound || !win || typeof win.addEventListener !== 'function') return;
      win.addEventListener('pointermove', onCropPointerMove);
      cropPointerMoveBound = true;
    }

    function unbindCropPointerMove() {
      if (!cropPointerMoveBound || !win || typeof win.removeEventListener !== 'function') return;
      win.removeEventListener('pointermove', onCropPointerMove);
      cropPointerMoveBound = false;
    }

    function hideCropOverlay() {
      cropSelecting = false;
      cropAnchor = null;
      unbindCropPointerMove();
      if (cropOverlay) {
        cropOverlay.hidden = true;
        cropOverlay.removeAttribute('data-has-anchor');
      }
      if (cropBox) {
        cropBox.hidden = true;
        if (cropBox.style) {
          cropBox.style.left = '';
          cropBox.style.top = '';
          cropBox.style.width = '';
          cropBox.style.height = '';
        }
      }
      if (cropHint) {
        cropHint.textContent = HINT_FIRST_CORNER;
      }
    }

    async function getCurrentBrowserWindow() {
      if (!chromeApi || !chromeApi.windows || typeof chromeApi.windows.getCurrent !== 'function') {
        return null;
      }
      try {
        return await chromeApi.windows.getCurrent();
      } catch {
        return null;
      }
    }

    async function updateBrowserWindow(windowId, bounds) {
      if (!Number.isInteger(windowId) || !bounds) return false;
      if (!chromeApi || !chromeApi.windows || typeof chromeApi.windows.update !== 'function') {
        return false;
      }
      try {
        await chromeApi.windows.update(windowId, bounds);
        return true;
      } catch {
        return false;
      }
    }

    function captureWindowBounds(winInfo) {
      if (!winInfo || !Number.isFinite(winInfo.width) || !Number.isFinite(winInfo.height)) {
        return null;
      }
      const bounds = {
        width: Math.round(winInfo.width),
        height: Math.round(winInfo.height)
      };
      if (Number.isFinite(winInfo.left)) {
        bounds.left = Math.round(winInfo.left);
      }
      if (Number.isFinite(winInfo.top)) {
        bounds.top = Math.round(winInfo.top);
      }
      return bounds;
    }

    async function shrinkWindowToCrop(cropRect, viewport, opSeq) {
      if (!cropLib || !cropRect) return;
      const currentWin = await getCurrentBrowserWindow();
      if (destroyed || opSeq !== windowBoundsOpSeq || !currentWin || !Number.isInteger(currentWin.id)) {
        return;
      }

      if (!preCropWindowBounds) {
        preCropWindowBounds = captureWindowBounds(currentWin);
        preCropWindowId = currentWin.id;
      }

      const targetBounds = cropLib.computeShrunkWindowBounds(
        cropRect,
        currentWin,
        viewport,
        {
          width: constants.MIN_POPOUT_WIDTH,
          height: constants.MIN_POPOUT_HEIGHT
        }
      );
      if (!targetBounds) return;
      if (destroyed || opSeq !== windowBoundsOpSeq) return;
      await updateBrowserWindow(currentWin.id, targetBounds);
    }

    async function restorePreCropWindowBounds(opSeq, clearSaved) {
      const saved = preCropWindowBounds;
      const savedWinId = preCropWindowId;
      if (clearSaved) {
        preCropWindowBounds = null;
        preCropWindowId = null;
      }
      if (!saved) return;

      let winId = Number.isInteger(savedWinId) ? savedWinId : null;
      if (winId === null) {
        const currentWin = await getCurrentBrowserWindow();
        if (!currentWin || !Number.isInteger(currentWin.id)) return;
        winId = currentWin.id;
      }
      if (destroyed || opSeq !== windowBoundsOpSeq) return;
      await updateBrowserWindow(winId, saved);
    }

    function applyCrop(cropRect) {
      clearMediaCropStyles(playerFrame);
      clearMediaCropStyles(nativeVideo);
      const mediaEl = getActiveMediaElement();
      if (!mediaEl || !applyCropStyles(mediaEl, cropRect)) {
        activeCrop = null;
        unbindCropResize();
        syncCropControls();
        return false;
      }
      activeCrop = cropRect;
      bindCropResize();
      syncCropControls();
      return true;
    }

    function startCropSelection() {
      if (destroyed || !currentSession || !cropLib || !getActiveMediaElement()) return;
      if (cropSelecting) return;

      if (activeCrop) {
        suspendedCrop = activeCrop;
        activeCrop = null;
        unbindCropResize();
        clearMediaCropStyles(playerFrame);
        clearMediaCropStyles(nativeVideo);
        if (preCropWindowBounds) {
          const opSeq = ++windowBoundsOpSeq;
          restorePreCropWindowBounds(opSeq, false);
        }
      }

      cropSelecting = true;
      cropAnchor = null;

      if (cropHint) {
        cropHint.textContent = HINT_FIRST_CORNER;
      }
      if (cropBox) {
        cropBox.hidden = true;
      }
      if (cropOverlay) {
        cropOverlay.removeAttribute('data-has-anchor');
        cropOverlay.hidden = false;
      }

      bindCropPointerMove();
      syncCropControls();
      wakeFloatingBar(false);
      announce('Crop mode active. Click first corner of the video, or press Escape to cancel.');
    }

    function cancelCropSelection() {
      if (!cropSelecting) return;
      hideCropOverlay();
      if (suspendedCrop) {
        const previous = suspendedCrop;
        suspendedCrop = null;
        if (applyCrop(previous)) {
          const opSeq = ++windowBoundsOpSeq;
          shrinkWindowToCrop(
            previous,
            { width: previous.baseWidth, height: previous.baseHeight },
            opSeq
          );
        }
        announce('Crop selection cancelled; previous crop restored.');
      } else {
        syncCropControls();
        announce('Crop selection cancelled.');
      }
      wakeFloatingBar(true);
    }

    function resetCrop(silent, options) {
      const shouldRestoreWindow = !options || options.restoreWindow !== false;
      const hadCropState = Boolean(activeCrop || suspendedCrop || cropSelecting || preCropWindowBounds);
      if (cropSelecting) {
        hideCropOverlay();
      }
      suspendedCrop = null;
      activeCrop = null;
      unbindCropResize();
      clearMediaCropStyles(playerFrame);
      clearMediaCropStyles(nativeVideo);
      syncCropControls();

      const opSeq = ++windowBoundsOpSeq;
      if (shouldRestoreWindow) {
        restorePreCropWindowBounds(opSeq, true);
      } else {
        preCropWindowBounds = null;
        preCropWindowId = null;
      }

      if (hadCropState) {
        wakeFloatingBar(true);
        if (!silent) {
          announce('Crop reset to full view.');
        }
      }
    }

    function onCropOverlayClick(event) {
      if (destroyed || !cropSelecting || !cropLib) return;
      if (event.button !== undefined && event.button !== 0) return;

      const vp = getViewport();
      const point = {
        x: clampToRange(event.clientX, 0, vp.width),
        y: clampToRange(event.clientY, 0, vp.height)
      };

      if (!cropAnchor) {
        cropAnchor = point;
        if (cropOverlay) {
          cropOverlay.setAttribute('data-has-anchor', 'true');
        }
        if (cropHint) {
          cropHint.textContent = HINT_SECOND_CORNER;
        }
        updateSelectionBox(point.x, point.y);
        announce('First corner set. Move to opposite corner and click to crop.');
        return;
      }

      const rect = cropLib.normalizeCropRect(cropAnchor, point, vp);
      if (!rect) {
        cropAnchor = null;
        if (cropOverlay) {
          cropOverlay.removeAttribute('data-has-anchor');
        }
        if (cropBox) {
          cropBox.hidden = true;
        }
        if (cropHint) {
          cropHint.textContent = HINT_FIRST_CORNER;
        }
        announce('Selection too small (minimum 32x32). Click first corner again or press Escape to cancel.');
        return;
      }

      hideCropOverlay();
      suspendedCrop = null;
      if (applyCrop(rect)) {
        const opSeq = ++windowBoundsOpSeq;
        shrinkWindowToCrop(rect, vp, opSeq);
      }
      wakeFloatingBar(true);
      announce('Video cropped. Press R or click Reset to restore full view.');
    }

    function onCropOverlayMouseMove(event) {
      if (destroyed || !cropSelecting || !cropAnchor) return;
      updateSelectionBox(event.clientX, event.clientY);
    }

    function onCropBtnClick() {
      if (cropSelecting) {
        cancelCropSelection();
      } else {
        startCropSelection();
      }
    }

    function onCropResetBtnClick() {
      resetCrop(false);
    }

    function onDocumentKeyDown(event) {
      if (destroyed || !currentSession) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key;
      if (key === 'Escape') {
        if (cropSelecting) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          cancelCropSelection();
        }
        return;
      }
      if (key === 'c' || key === 'C') {
        if (event.repeat) return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (cropSelecting) {
          cancelCropSelection();
        } else {
          startCropSelection();
        }
        return;
      }
      if (key === 'r' || key === 'R') {
        if (activeCrop || suspendedCrop) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          resetCrop(false);
        }
      }
    }

    const draggable =
      floatingBar && drag
        ? drag.attachDraggable({
            target: floatingBar,
            handle: floatingBar,
            win,
            getBounds: () => {
              const vp = getViewport();
              return {
                width: vp.width,
                height: vp.height,
                left: 0,
                top: 0
              };
            },
            ignoreSelector: 'select, option, button',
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
        floatingBar.hidden = false;
      }

      if (selectEl) {
        selectEl.hidden = total <= 1;
        selectEl.textContent = '';
        for (const item of items) {
          const opt = doc.createElement('option');
          opt.value = String(item.index);
          opt.textContent = playlist.formatPlaylistOptionLabel(item, total);
          selectEl.appendChild(opt);
        }
        selectEl.value = String(currentSession.activeIndex);
      }

      syncCropControls();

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
      resetCrop(true);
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

      resetCrop(true);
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

    if (cropBtn) {
      cropBtn.addEventListener('click', onCropBtnClick);
    }
    if (cropResetBtn) {
      cropResetBtn.addEventListener('click', onCropResetBtnClick);
    }
    if (cropOverlay) {
      cropOverlay.addEventListener('click', onCropOverlayClick);
      cropOverlay.addEventListener('mousemove', onCropOverlayMouseMove);
    }
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', onDocumentKeyDown);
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
      resetCrop(true, { restoreWindow: false });
      if (draggable) draggable.destroy();
      teardownNativeVideo();
      if (cropBtn) {
        cropBtn.removeEventListener('click', onCropBtnClick);
      }
      if (cropResetBtn) {
        cropResetBtn.removeEventListener('click', onCropResetBtnClick);
      }
      if (cropOverlay) {
        cropOverlay.removeEventListener('click', onCropOverlayClick);
        cropOverlay.removeEventListener('mousemove', onCropOverlayMouseMove);
      }
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('keydown', onDocumentKeyDown);
      }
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
      getCrop: () => activeCrop,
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
