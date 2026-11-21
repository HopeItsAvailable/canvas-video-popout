(function (root) {
  'use strict';

  function resolveDeps(injected) {
    if (injected) return injected;
    return root.__CVP__;
  }

  function isHostedInExtensionPopout(win, chromeApi) {
    try {
      if (!win || !win.location) return false;
      const extOrigin =
        chromeApi && chromeApi.runtime && typeof chromeApi.runtime.getURL === 'function'
          ? chromeApi.runtime.getURL('').replace(/\/+$/, '')
          : '';
      const ancestors = win.location.ancestorOrigins;
      if (ancestors && ancestors.length > 0) {
        for (let i = 0; i < ancestors.length; i += 1) {
          const origin = ancestors[i];
          if (extOrigin) {
            if (origin === extOrigin) return true;
          } else if (typeof origin === 'string' && origin.startsWith('chrome-extension://')) {
            return true;
          }
        }
      }
    } catch {
      // Ignore cross-origin security checks.
    }
    return false;
  }

  function getCaptionTracks(video) {
    if (!video || !video.textTracks) return [];
    const list = [];
    for (let i = 0; i < video.textTracks.length; i += 1) {
      const track = video.textTracks[i];
      if (!track) continue;
      if (!track.kind || track.kind === 'captions' || track.kind === 'subtitles') {
        list.push(track);
      }
    }
    return list;
  }

  function getCaptionsState(video) {
    const tracks = getCaptionTracks(video);
    const hasDomTracks =
      typeof video.querySelectorAll === 'function' &&
      video.querySelectorAll('track[kind="captions"], track[kind="subtitles"], track:not([kind])').length > 0;
    const hasCaptions = tracks.length > 0 || hasDomTracks;
    const captionsEnabled = tracks.some((t) => t.mode === 'showing');
    return { hasCaptions, captionsEnabled };
  }

  function toggleVideoCaptions(video, forceEnabled) {
    const tracks = getCaptionTracks(video);
    if (tracks.length === 0) {
      return { hasCaptions: false, captionsEnabled: false };
    }
    const currentlyShowing = tracks.some((t) => t.mode === 'showing');
    const nextEnabled = typeof forceEnabled === 'boolean' ? forceEnabled : !currentlyShowing;
    if (nextEnabled) {
      tracks.forEach((t, idx) => {
        t.mode = idx === 0 ? 'showing' : 'disabled';
      });
    } else {
      tracks.forEach((t) => {
        t.mode = 'disabled';
      });
    }
    return { hasCaptions: true, captionsEnabled: nextEnabled };
  }

  function findVideosDeep(rootNode, found = []) {
    if (!rootNode || typeof rootNode.querySelectorAll !== 'function') return found;
    const direct = Array.from(rootNode.querySelectorAll('video'));
    for (const v of direct) {
      if (!found.includes(v)) found.push(v);
    }
    const all = Array.from(rootNode.querySelectorAll('*'));
    for (const el of all) {
      if (el && el.shadowRoot && !el.hasAttribute('data-cvp-overlay-host')) {
        findVideosDeep(el.shadowRoot, found);
      }
    }
    return found;
  }

  function findVideoOverlayContainer(video, doc) {
    let candidate = video.parentElement;
    if (!candidate && typeof video.getRootNode === 'function') {
      const rootNode = video.getRootNode();
      if (rootNode && rootNode.host) {
        candidate = rootNode.host.parentElement || rootNode.host;
      }
    }
    if (!candidate || candidate === doc.body || candidate === doc.documentElement) {
      return doc.body || doc.documentElement;
    }
    // If the video itself is currently hidden (e.g. inside an inactive Canvas tab),
    // keep the pill attached to its immediate wrapper so it doesn't escape onto a visible ancestor.
    const videoRect = typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : null;
    if (videoRect && videoRect.width === 0 && videoRect.height === 0) {
      return candidate;
    }
    // Prefer the nearest player wrapper that isn't zero-sized.
    let depth = 0;
    while (candidate && candidate !== doc.body && depth < 3) {
      const rect = typeof candidate.getBoundingClientRect === 'function' ? candidate.getBoundingClientRect() : null;
      if (!rect || (rect.width >= 160 && rect.height >= 90)) {
        return candidate;
      }
      candidate = candidate.parentElement;
      depth += 1;
    }
    return video.parentElement || doc.body;
  }

  function ensureIframeWrapper(iframe, doc) {
    const parent = iframe.parentElement;
    if (!parent) return null;
    if (parent.hasAttribute('data-cvp-iframe-wrap')) {
      return parent;
    }
    // Only wrap if parent has multiple media siblings or isn't already a dedicated single-child wrapper.
    const siblingIframes =
      typeof parent.querySelectorAll === 'function' ? parent.querySelectorAll(':scope > iframe') : [];
    if (siblingIframes.length === 1 && parent !== doc.body && parent !== doc.documentElement) {
      parent.setAttribute('data-cvp-iframe-wrap', 'true');
      return parent;
    }
    const wrapper = doc.createElement('div');
    wrapper.setAttribute('data-cvp-iframe-wrap', 'true');
    wrapper.style.position = 'relative';
    wrapper.style.display = 'inline-block';
    wrapper.style.maxWidth = '100%';
    parent.insertBefore(wrapper, iframe);
    wrapper.appendChild(iframe);
    return wrapper;
  }

  function initContentScript(win, doc, chromeApi, injectedDeps) {
    const deps = resolveDeps(injectedDeps);
    const { constants, url, speed, playlist, messaging, overlay } = deps;
    const { MESSAGE_TYPES, STORAGE_KEYS, POST_MESSAGE_CHANNEL } = constants;

    const isTopFrame = win === win.top;
    let isPopoutChild = isHostedInExtensionPopout(win, chromeApi);
    let frameContextResolved = false;
    let popoutSessionId = null;
    let tabNonce = '';
    let preferredRate = constants.DEFAULT_SPEED;
    let pendingInitialTime = 0;
    let pendingAutoPlay = false;
    let initialTimeApplied = false;
    let lastProgressSentAt = 0;

    const videoEntries = new Map(); // videoEl -> { speedCtrl, pill, container, cleanupFns }
    const iframeEntries = new Map(); // iframeEl -> { wrapper, pill, src }
    const readySubframeUrls = new Set();
    const readySubframeSources = new Set();
    const pendingSubframeMessages = [];
    let scanScheduled = false;

    function persistPreferredRate(rate) {
      preferredRate = speed.clampSpeed(rate);
      const area = messaging.getLocalStorage(chromeApi);
      messaging.storageSet(area, { [STORAGE_KEYS.PLAYBACK_RATE]: preferredRate });
    }

    function applyRateToAllVideos(rate, fromUser) {
      preferredRate = speed.clampSpeed(rate);
      for (const entry of videoEntries.values()) {
        if (fromUser) {
          entry.speedCtrl.setUserSpeed(preferredRate);
        } else {
          entry.speedCtrl.syncExternalSpeed(preferredRate);
        }
        if (entry.pill) entry.pill.updateSpeedUI(preferredRate);
      }
      for (const entry of iframeEntries.values()) {
        if (entry.pill) entry.pill.updateSpeedUI(preferredRate);
      }
    }

    function hasPendingInitialSeek() {
      return !frameContextResolved || (!initialTimeApplied && (pendingInitialTime > 0 || pendingAutoPlay));
    }

    function sendPopoutPlaybackUpdate(video, force) {
      if (!isPopoutChild || !video || hasPendingInitialSeek()) return;
      const now = Date.now();
      if (!force && now - lastProgressSentAt < 1200) return;
      lastProgressSentAt = now;
      const cap = getCaptionsState(video);
      messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.POPOUT_PLAYBACK_UPDATE,
          sessionId: popoutSessionId,
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          paused: Boolean(video.paused),
          hasCaptions: cap.hasCaptions,
          captionsEnabled: cap.captionsEnabled
        },
        chromeApi
      );
    }

    function applyInitialTimeIfPending(video, fromLoadedMetadata) {
      if (!isPopoutChild || !frameContextResolved || initialTimeApplied || !video) return;
      if (pendingInitialTime <= 0 && !pendingAutoPlay) {
        initialTimeApplied = true;
        return;
      }
      if (!fromLoadedMetadata && video.readyState < 1) return;

      initialTimeApplied = true;
      if (pendingInitialTime > 0) {
        try {
          const duration = Number(video.duration);
          const target =
            Number.isFinite(duration) && duration > 1
              ? Math.min(pendingInitialTime, duration - 0.5)
              : pendingInitialTime;
          if (target > 0) {
            video.currentTime = target;
          }
        } catch {
          // Ignore seek errors on unseekable streams.
        }
      }
      if (pendingAutoPlay && typeof video.play === 'function') {
        try {
          Promise.resolve(video.play()).catch(() => {});
        } catch {
          // Ignore autoplay restriction errors.
        }
      }
    }

    function announceSubframeReady(video) {
      if (isTopFrame || isPopoutChild) return;
      const cap = getCaptionsState(video);
      messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.SUBFRAME_VIDEO_READY,
          frameUrl: win.location.href
        },
        chromeApi
      );
      if (tabNonce && win.top && typeof win.top.postMessage === 'function') {
        try {
          win.top.postMessage(
            {
              channel: POST_MESSAGE_CHANNEL,
              nonce: tabNonce,
              type: 'SUBFRAME_READY',
              href: win.location.href,
              hasCaptions: cap.hasCaptions,
              captionsEnabled: cap.captionsEnabled
            },
            '*'
          );
        } catch {
          // Ignore postMessage restriction.
        }
      }
    }

    async function requestPopoutFromVideo(video) {
      const cap = getCaptionsState(video);
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const wasPlaying = !video.paused && !video.ended;

      try {
        video.pause();
      } catch {
        // Ignore pause errors.
      }

      const videoSrc = playlist.getVideoSrc(video, win.location.href);
      const extracted = isTopFrame ? playlist.extractPlaylist(doc, win.location.href) : [];
      const activeSrc = isTopFrame ? videoSrc || win.location.href : win.location.href;

      await messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.OPEN_POPOUT,
          activeSrc,
          activeType: isTopFrame && videoSrc ? 'video' : 'iframe',
          tracks: isTopFrame ? playlist.extractTracks(video, win.location.href) : undefined,
          playlist: extracted,
          sourcePageTitle: doc.title,
          sourcePageUrl: win.location.href,
          currentTime,
          wasPlaying,
          playbackRate: preferredRate,
          hasCaptions: cap.hasCaptions,
          captionsEnabled: cap.captionsEnabled
        },
        chromeApi
      );
    }

    async function requestPopoutFromIframe(iframe) {
      const iframeSrc = url.getIframeSrc(iframe, win.location.href);
      const extracted = playlist.extractPlaylist(doc, win.location.href);
      const activeIndex = playlist.findActiveItemIndex(extracted, iframeSrc);

      await messaging.sendRuntimeMessage(
        {
          type: MESSAGE_TYPES.OPEN_POPOUT,
          activeSrc: iframeSrc,
          activeType: 'iframe',
          playlist: extracted,
          activeIndex,
          sourcePageTitle: doc.title,
          sourcePageUrl: win.location.href,
          currentTime: 0,
          wasPlaying: false,
          playbackRate: preferredRate
        },
        chromeApi
      );
    }

    function attachVideo(video) {
      if (videoEntries.has(video)) return;

      const speedCtrl = speed.createSpeedController({
        video,
        initialRate: preferredRate,
        onRatePersist: (rate) => persistPreferredRate(rate),
        onRateApplied: (rate) => {
          const entry = videoEntries.get(video);
          if (entry && entry.pill) entry.pill.updateSpeedUI(rate);
        }
      });

      const cap = getCaptionsState(video);
      let pill = null;
      let container = null;

      if (!isPopoutChild) {
        container = findVideoOverlayContainer(video, doc);
        if (container) {
          pill = overlay.createFloatingPill({
            container,
            doc,
            initialRate: preferredRate,
            hasCaptions: cap.hasCaptions,
            captionsEnabled: cap.captionsEnabled,
            onPopout: () => {
              requestPopoutFromVideo(video);
            },
            onSpeedChange: (rate) => {
              applyRateToAllVideos(rate, true);
            },
            onCaptionsToggle: () => {
              const res = toggleVideoCaptions(video);
              return res.captionsEnabled;
            }
          });
        }
      }

      const cleanupFns = [];

      const syncCaptionsUI = () => {
        const nextCap = getCaptionsState(video);
        const entry = videoEntries.get(video);
        if (entry && entry.pill) {
          entry.pill.updateCaptionsUI(nextCap.hasCaptions, nextCap.captionsEnabled);
        }
        if (isPopoutChild) {
          sendPopoutPlaybackUpdate(video, true);
        }
      };

      if (video.textTracks && typeof video.textTracks.addEventListener === 'function') {
        const trackEvents = ['addtrack', 'removetrack', 'change'];
        for (const evt of trackEvents) {
          video.textTracks.addEventListener(evt, syncCaptionsUI);
          cleanupFns.push(() => video.textTracks.removeEventListener(evt, syncCaptionsUI));
        }
      }

      const onMeta = () => {
        if (isPopoutChild) {
          applyInitialTimeIfPending(video, true);
        }
        syncCaptionsUI();
      };
      const onTimeUpdate = () => sendPopoutPlaybackUpdate(video, false);
      const onStateEvent = () => sendPopoutPlaybackUpdate(video, true);

      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('timeupdate', onTimeUpdate);
      video.addEventListener('pause', onStateEvent);
      video.addEventListener('seeked', onStateEvent);
      cleanupFns.push(() => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('timeupdate', onTimeUpdate);
        video.removeEventListener('pause', onStateEvent);
        video.removeEventListener('seeked', onStateEvent);
      });

      videoEntries.set(video, { speedCtrl, pill, container, cleanupFns });

      if (isPopoutChild) {
        applyInitialTimeIfPending(video);
        sendPopoutPlaybackUpdate(video, true);
      } else {
        announceSubframeReady(video);
      }
    }

    function attachIframe(iframe) {
      if (!isTopFrame || isPopoutChild) return;
      if (iframeEntries.has(iframe)) return;
      if (!url.isVideoIframe(iframe, win.location.href)) return;

      const src = url.getIframeSrc(iframe, win.location.href);
      if (!src) return;

      const wrapper = ensureIframeWrapper(iframe, doc);
      if (!wrapper) return;

      const pill = overlay.createFloatingPill({
        container: wrapper,
        doc,
        initialRate: preferredRate,
        hasCaptions: false,
        captionsEnabled: false,
        onPopout: () => {
          requestPopoutFromIframe(iframe);
        },
        onSpeedChange: (rate) => {
          preferredRate = speed.clampSpeed(rate);
          persistPreferredRate(preferredRate);
          for (const entry of iframeEntries.values()) {
            if (entry.pill) entry.pill.updateSpeedUI(preferredRate);
          }
        }
      });

      iframeEntries.set(iframe, { wrapper, pill, src });

      // If a child frame inside this iframe already announced readiness before attachIframe ran,
      // hide the fallback pill immediately so duplicate pills never appear.
      if (isIframeAlreadyReady(iframe, src)) {
        pill.setHidden(true);
      }
    }

    function isNodeConnected(node) {
      if (!node) return false;
      if (typeof node.isConnected === 'boolean') return node.isConnected;
      return doc.contains(node);
    }

    function cleanupDetached() {
      for (const [video, entry] of videoEntries.entries()) {
        if (!isNodeConnected(video)) {
          entry.speedCtrl.destroy();
          if (entry.pill) entry.pill.destroy();
          entry.cleanupFns.forEach((fn) => fn());
          videoEntries.delete(video);
        }
      }
      for (const [iframe, entry] of iframeEntries.entries()) {
        if (!isNodeConnected(iframe)) {
          if (entry.pill) entry.pill.destroy();
          iframeEntries.delete(iframe);
        }
      }
    }

    function scanDom() {
      cleanupDetached();
      const videos = findVideosDeep(doc);
      for (const video of videos) {
        attachVideo(video);
      }
      if (isTopFrame && !isPopoutChild && url.isCanvasHost(win.location.href)) {
        const iframes = Array.from(doc.querySelectorAll('iframe'));
        for (const iframe of iframes) {
          attachIframe(iframe);
        }
      }
    }

    function scheduleScan() {
      if (scanScheduled) return;
      scanScheduled = true;
      const run = () => {
        scanScheduled = false;
        scanDom();
      };
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(run);
      } else {
        setTimeout(run, 16);
      }
    }

    function isDescendantWindow(candidateWin, ancestorWin) {
      if (!candidateWin || !ancestorWin) return false;
      if (candidateWin === ancestorWin) return true;
      try {
        let cur = candidateWin;
        let depth = 0;
        while (cur && cur !== win && depth < 10) {
          const parent = cur.parent;
          if (!parent || parent === cur) break;
          if (parent === ancestorWin) return true;
          cur = parent;
          depth += 1;
        }
      } catch {
        // Ignore cross-origin security restrictions.
      }
      return false;
    }

    function isIframeAlreadyReady(iframe, src) {
      for (const source of readySubframeSources) {
        if (isDescendantWindow(source, iframe.contentWindow)) {
          return true;
        }
      }
      if (src) {
        for (const frameUrl of readySubframeUrls) {
          if (url.urlsMatchLoosely(src, frameUrl)) {
            return true;
          }
        }
      }
      return false;
    }

    function hideIframePillByUrlOrSource(frameUrl, eventSource) {
      if (frameUrl) readySubframeUrls.add(frameUrl);
      if (eventSource) readySubframeSources.add(eventSource);
      for (const [iframe, entry] of iframeEntries.entries()) {
        const matchedSource = eventSource && isDescendantWindow(eventSource, iframe.contentWindow);
        const matchedUrl = frameUrl && url.urlsMatchLoosely(entry.src, frameUrl);
        if (matchedSource || matchedUrl) {
          if (entry.pill) entry.pill.setHidden(true);
          return true;
        }
      }
      return false;
    }

    function handleRuntimeMessage(message) {
      if (!message || typeof message.type !== 'string') return undefined;

      switch (message.type) {
        case MESSAGE_TYPES.EXTRACT_PLAYLIST: {
          if (!isTopFrame) return undefined;
          const items = playlist.extractPlaylist(doc, win.location.href);
          let visibleActiveSrc = '';
          for (const [iframe, entry] of iframeEntries.entries()) {
            const rect = typeof iframe.getBoundingClientRect === 'function' ? iframe.getBoundingClientRect() : null;
            if (rect && rect.width > 0 && rect.height > 0) {
              visibleActiveSrc = entry.src;
              break;
            }
          }
          return {
            playlist: items,
            visibleActiveSrc,
            pageTitle: doc.title,
            pageUrl: win.location.href
          };
        }

        case MESSAGE_TYPES.PAUSE_ALL: {
          for (const video of videoEntries.keys()) {
            try {
              video.pause();
            } catch {
              // Ignore pause errors.
            }
          }
          return { ok: true };
        }

        case MESSAGE_TYPES.SET_SPEED: {
          applyRateToAllVideos(message.playbackRate, false);
          return { ok: true, playbackRate: preferredRate };
        }

        case MESSAGE_TYPES.TOGGLE_CAPTIONS: {
          const firstVideo = videoEntries.keys().next().value;
          if (!firstVideo) return undefined;
          const res = toggleVideoCaptions(firstVideo, message.enabled);
          const entry = videoEntries.get(firstVideo);
          if (entry && entry.pill) {
            entry.pill.updateCaptionsUI(res.hasCaptions, res.captionsEnabled);
          }
          if (isPopoutChild) {
            sendPopoutPlaybackUpdate(firstVideo, true);
          }
          return { ok: true, ...res };
        }

        case MESSAGE_TYPES.RESTORE_FROM_POPOUT: {
          if (message.playbackRate !== undefined) {
            applyRateToAllVideos(message.playbackRate, false);
          }
          if (Number.isFinite(message.currentTime) && message.currentTime > 0) {
            let targetVideo = null;
            if (message.activeSrc) {
              for (const video of videoEntries.keys()) {
                const videoSrc = playlist.getVideoSrc(video, win.location.href);
                if (videoSrc && url.urlsMatchLoosely(videoSrc, message.activeSrc)) {
                  targetVideo = video;
                  break;
                }
              }
            }
            if (!targetVideo && (!message.activeSrc || url.urlsMatchLoosely(win.location.href, message.activeSrc))) {
              targetVideo = videoEntries.keys().next().value || null;
            }
            if (targetVideo) {
              try {
                targetVideo.currentTime = message.currentTime;
              } catch {
                // Ignore seek errors.
              }
            }
          }
          return { ok: true };
        }

        case MESSAGE_TYPES.HIDE_IFRAME_PILL: {
          if (!isTopFrame) return undefined;
          hideIframePillByUrlOrSource(message.frameUrl, null);
          return { ok: true };
        }

        case MESSAGE_TYPES.ACTION_POPOUT_CURRENT: {
          if (!isTopFrame) return undefined;
          const firstVideo = videoEntries.keys().next().value;
          if (firstVideo) {
            requestPopoutFromVideo(firstVideo);
            return { ok: true };
          }
          // Prefer visible video iframe, otherwise first video iframe.
          let chosenIframe = null;
          for (const iframe of iframeEntries.keys()) {
            const rect = typeof iframe.getBoundingClientRect === 'function' ? iframe.getBoundingClientRect() : null;
            if (rect && rect.width > 0 && rect.height > 0) {
              chosenIframe = iframe;
              break;
            }
          }
          if (!chosenIframe) {
            chosenIframe = iframeEntries.keys().next().value || null;
          }
          if (chosenIframe) {
            requestPopoutFromIframe(chosenIframe);
            return { ok: true };
          }
          return { ok: false, error: 'No Canvas video detected on this page.' };
        }

        default:
          return undefined;
      }
    }

    function onWindowMessage(event) {
      if (!isTopFrame) return;
      const data = event && event.data;
      if (!data || data.channel !== POST_MESSAGE_CHANNEL) return;
      if (!tabNonce) {
        if (pendingSubframeMessages.length < 32) {
          pendingSubframeMessages.push({ data, source: event.source });
        }
        return;
      }
      if (data.nonce !== tabNonce) return;
      if (data.type === 'SUBFRAME_READY') {
        hideIframePillByUrlOrSource(data.href, event.source);
      }
    }

    function onStorageChanged(changes, areaName) {
      if (areaName !== 'local') return;
      const rateChange = changes && changes[STORAGE_KEYS.PLAYBACK_RATE];
      if (rateChange && rateChange.newValue !== undefined) {
        applyRateToAllVideos(rateChange.newValue, false);
      }
    }

    if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
      chromeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        const result = handleRuntimeMessage(message);
        if (result !== undefined) {
          sendResponse(result);
        }
      });
    }

    if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
      chromeApi.storage.onChanged.addListener(onStorageChanged);
    }

    if (isTopFrame && typeof win.addEventListener === 'function') {
      win.addEventListener('message', onWindowMessage);
    }

    let observer = null;
    if (typeof MutationObserver === 'function' && doc.documentElement) {
      observer = new MutationObserver(() => {
        scheduleScan();
      });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }

    async function bootstrap() {
      const localData = await messaging.storageGet(messaging.getLocalStorage(chromeApi), [
        STORAGE_KEYS.PLAYBACK_RATE
      ]);
      if (localData[STORAGE_KEYS.PLAYBACK_RATE] !== undefined) {
        preferredRate = speed.clampSpeed(localData[STORAGE_KEYS.PLAYBACK_RATE]);
      }

      const ctx = await messaging.sendRuntimeMessage(
        { type: MESSAGE_TYPES.GET_FRAME_CONTEXT },
        chromeApi
      );
      if (ctx && ctx.ok) {
        preferredRate = speed.clampSpeed(ctx.playbackRate);
        if (ctx.isPopoutChild) {
          isPopoutChild = true;
          popoutSessionId = ctx.sessionId || null;
          pendingInitialTime = Number(ctx.initialTime) || 0;
          pendingAutoPlay = Boolean(ctx.shouldAutoPlay);
          // Tear down any pills mounted prior to context resolution.
          for (const entry of videoEntries.values()) {
            if (entry.pill) {
              entry.pill.destroy();
              entry.pill = null;
            }
          }
        } else if (ctx.tabNonce) {
          tabNonce = ctx.tabNonce;
          while (pendingSubframeMessages.length > 0) {
            const pending = pendingSubframeMessages.shift();
            if (pending.data && pending.data.nonce === tabNonce && pending.data.type === 'SUBFRAME_READY') {
              hideIframePillByUrlOrSource(pending.data.href, pending.source);
            }
          }
        }
      }

      frameContextResolved = true;
      scanDom();
      applyRateToAllVideos(preferredRate, false);
      for (const video of videoEntries.keys()) {
        if (isPopoutChild) {
          applyInitialTimeIfPending(video);
          sendPopoutPlaybackUpdate(video, false);
        } else {
          announceSubframeReady(video);
        }
      }
    }

    bootstrap();

    function destroy() {
      if (observer) observer.disconnect();
      if (isTopFrame && typeof win.removeEventListener === 'function') {
        win.removeEventListener('message', onWindowMessage);
      }
      if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged) {
        chromeApi.storage.onChanged.removeListener(onStorageChanged);
      }
      for (const entry of videoEntries.values()) {
        entry.speedCtrl.destroy();
        if (entry.pill) entry.pill.destroy();
        entry.cleanupFns.forEach((fn) => fn());
      }
      videoEntries.clear();
      for (const entry of iframeEntries.values()) {
        if (entry.pill) entry.pill.destroy();
      }
      iframeEntries.clear();
    }

    return {
      scanDom,
      handleRuntimeMessage,
      destroy
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      isHostedInExtensionPopout,
      getCaptionTracks,
      getCaptionsState,
      toggleVideoCaptions,
      initContentScript
    };
  } else if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    initContentScript(window, document, typeof chrome !== 'undefined' ? chrome : null);
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
