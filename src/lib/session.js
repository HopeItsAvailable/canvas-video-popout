(function (root, factory) {
  'use strict';
  const speedLib =
    (typeof module === 'object' && module.exports && require('./speed.js')) ||
    (root.__CVP__ && root.__CVP__.speed);
  const urlLib =
    (typeof module === 'object' && module.exports && require('./url.js')) ||
    (root.__CVP__ && root.__CVP__.url);
  const api = factory(speedLib, urlLib);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.session = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (speedLib, urlLib) {
  'use strict';

  function createSessionId(now, rand) {
    const ts = typeof now === 'number' ? now : Date.now();
    const r = typeof rand === 'number' ? rand : Math.random();
    const suffix = Math.floor(r * 1e9)
      .toString(36)
      .padStart(6, '0');
    return `cvp-${ts.toString(36)}-${suffix}`;
  }

  function sanitizePlaylist(rawList) {
    if (!Array.isArray(rawList)) return [];
    const cleaned = [];
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const safeSrc = urlLib ? urlLib.isSafeHttpUrl(entry.src) : entry.src;
      if (!safeSrc) continue;
      const item = {
        index: cleaned.length,
        title: String(entry.title || `Video ${cleaned.length + 1}`).trim() || `Video ${cleaned.length + 1}`,
        src: safeSrc,
        type: entry.type === 'video' ? 'video' : 'iframe'
      };
      if (Array.isArray(entry.tracks) && entry.tracks.length > 0) {
        item.tracks = entry.tracks
          .filter((t) => t && urlLib && urlLib.isSafeHttpUrl(t.src))
          .map((t) => ({
            src: urlLib.isSafeHttpUrl(t.src),
            kind: String(t.kind || 'subtitles'),
            srclang: String(t.srclang || ''),
            label: String(t.label || 'Captions'),
            default: Boolean(t.default)
          }));
      }
      cleaned.push(item);
    }
    return cleaned;
  }

  function clampIndex(index, length) {
    if (!length || length <= 0) return 0;
    const n = Number(index);
    if (!Number.isFinite(n)) return 0;
    return Math.min(length - 1, Math.max(0, Math.trunc(n)));
  }

  function sanitizeTime(seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100) / 100;
  }

  function createSession(input) {
    const data = input || {};
    const playlist = sanitizePlaylist(data.playlist);
    const activeIndex = clampIndex(data.activeIndex, playlist.length);
    const playbackRate = speedLib ? speedLib.clampSpeed(data.playbackRate) : 1;

    return {
      sessionId: data.sessionId || createSessionId(),
      sourceTabId: Number.isInteger(data.sourceTabId) ? data.sourceTabId : null,
      sourceWindowId: Number.isInteger(data.sourceWindowId) ? data.sourceWindowId : null,
      sourcePageTitle: String(data.sourcePageTitle || 'Canvas Lecture').trim() || 'Canvas Lecture',
      sourcePageUrl: (urlLib && urlLib.isSafeHttpUrl(data.sourcePageUrl)) || '',
      popoutWindowId: Number.isInteger(data.popoutWindowId) ? data.popoutWindowId : null,
      popoutTabId: Number.isInteger(data.popoutTabId) ? data.popoutTabId : null,
      playlist,
      activeIndex,
      currentTime: sanitizeTime(data.currentTime),
      initialTimeConsumed: false,
      wasPlaying: Boolean(data.wasPlaying),
      playbackRate,
      hasCaptions: Boolean(data.hasCaptions),
      captionsEnabled: Boolean(data.captionsEnabled),
      createdAt: Number.isFinite(data.createdAt) ? data.createdAt : Date.now()
    };
  }

  function getActiveItem(session) {
    if (!session || !Array.isArray(session.playlist) || session.playlist.length === 0) {
      return null;
    }
    const idx = clampIndex(session.activeIndex, session.playlist.length);
    return session.playlist[idx] || null;
  }

  function canStepBack(session) {
    return Boolean(session && Array.isArray(session.playlist) && session.activeIndex > 0);
  }

  function canStepNext(session) {
    return Boolean(
      session &&
        Array.isArray(session.playlist) &&
        session.playlist.length > 0 &&
        session.activeIndex < session.playlist.length - 1
    );
  }

  function navigateSession(session, targetIndex) {
    if (!session || !Array.isArray(session.playlist) || session.playlist.length === 0) {
      return session;
    }
    const nextIndex = clampIndex(targetIndex, session.playlist.length);
    if (nextIndex === session.activeIndex) {
      return session;
    }
    return {
      ...session,
      activeIndex: nextIndex,
      currentTime: 0,
      initialTimeConsumed: true,
      hasCaptions: false,
      captionsEnabled: false
    };
  }

  function stepSession(session, delta) {
    if (!session) return session;
    return navigateSession(session, session.activeIndex + (Number(delta) || 0));
  }

  function updateSessionPlayback(session, patch) {
    if (!session || !patch || typeof patch !== 'object') return session;
    const next = { ...session };
    if (patch.currentTime !== undefined) {
      next.currentTime = sanitizeTime(patch.currentTime);
    }
    if (patch.playbackRate !== undefined && speedLib) {
      next.playbackRate = speedLib.clampSpeed(patch.playbackRate);
    }
    if (patch.wasPlaying !== undefined) {
      next.wasPlaying = Boolean(patch.wasPlaying);
    }
    if (patch.hasCaptions !== undefined) {
      next.hasCaptions = Boolean(patch.hasCaptions);
    }
    if (patch.captionsEnabled !== undefined) {
      next.captionsEnabled = Boolean(patch.captionsEnabled);
    }
    if (patch.initialTimeConsumed !== undefined) {
      next.initialTimeConsumed = Boolean(patch.initialTimeConsumed);
    }
    return next;
  }

  return Object.freeze({
    createSessionId,
    sanitizePlaylist,
    clampIndex,
    sanitizeTime,
    createSession,
    getActiveItem,
    canStepBack,
    canStepNext,
    navigateSession,
    stepSession,
    updateSessionPlayback
  });
});
