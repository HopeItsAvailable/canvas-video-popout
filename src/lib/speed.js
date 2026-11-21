(function (root, factory) {
  'use strict';
  const constants =
    (typeof module === 'object' && module.exports && require('./constants.js')) ||
    (root.__CVP__ && root.__CVP__.constants);
  const api = factory(constants);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.speed = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (constants) {
  'use strict';

  const MIN_SPEED = constants ? constants.MIN_SPEED : 0.5;
  const MAX_SPEED = constants ? constants.MAX_SPEED : 3.0;
  const SPEED_STEP = constants ? constants.SPEED_STEP : 0.25;
  const DEFAULT_SPEED = constants ? constants.DEFAULT_SPEED : 1.0;
  const SPEED_PRESETS = constants ? constants.SPEED_PRESETS : [1, 1.25, 1.5, 1.75, 2];

  const EPSILON = 0.001;
  const MAX_ENFORCE_BURST = 6;
  const BURST_WINDOW_MS = 150;

  function roundRate(rate) {
    return Math.round(rate * 100) / 100;
  }

  function clampSpeed(rate) {
    const n = Number(rate);
    if (!Number.isFinite(n) || n <= 0) {
      return DEFAULT_SPEED;
    }
    const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, n));
    return roundRate(clamped);
  }

  function stepSpeed(currentRate, delta) {
    const base = clampSpeed(currentRate);
    const step = Number.isFinite(Number(delta)) ? Number(delta) : SPEED_STEP;
    const next = Math.round((base + step) / SPEED_STEP) * SPEED_STEP;
    return clampSpeed(next);
  }

  function formatSpeed(rate) {
    const clamped = clampSpeed(rate);
    const str = Number.isInteger(clamped)
      ? String(clamped)
      : String(clamped).replace(/\.?0+$/, '');
    return `${str}x`;
  }

  function isPresetSpeed(rate) {
    const clamped = clampSpeed(rate);
    return SPEED_PRESETS.some((preset) => Math.abs(preset - clamped) < EPSILON);
  }

  function createSpeedController(options) {
    const {
      video,
      initialRate = DEFAULT_SPEED,
      onRatePersist = null,
      onRateApplied = null,
      now = () => Date.now()
    } = options || {};

    if (!video || typeof video.addEventListener !== 'function') {
      throw new TypeError('createSpeedController requires a valid video element');
    }

    let preferredRate = clampSpeed(initialRate);
    let applyingProgrammatically = false;
    let burstCount = 0;
    let burstWindowStart = 0;
    let destroyed = false;

    function applyToVideo(rate) {
      if (destroyed) return false;
      const target = clampSpeed(rate);
      const ts = now();
      if (ts - burstWindowStart > BURST_WINDOW_MS) {
        burstWindowStart = ts;
        burstCount = 0;
      }
      if (burstCount >= MAX_ENFORCE_BURST) {
        return false;
      }
      burstCount += 1;

      applyingProgrammatically = true;
      try {
        if (typeof video.defaultPlaybackRate === 'number' || 'defaultPlaybackRate' in video) {
          video.defaultPlaybackRate = target;
        }
        if (Math.abs((video.playbackRate || DEFAULT_SPEED) - target) > EPSILON) {
          video.playbackRate = target;
        }
      } finally {
        applyingProgrammatically = false;
      }

      if (typeof onRateApplied === 'function') {
        onRateApplied(target);
      }
      return true;
    }

    function enforceIfNeeded() {
      if (destroyed || applyingProgrammatically) return;
      const current = Number(video.playbackRate);
      if (!Number.isFinite(current) || Math.abs(current - preferredRate) > EPSILON) {
        applyToVideo(preferredRate);
      }
    }

    function handleRateChange() {
      if (destroyed || applyingProgrammatically) return;
      const current = Number(video.playbackRate);
      if (!Number.isFinite(current) || Math.abs(current - preferredRate) > EPSILON) {
        // Override player-initiated resets (e.g. back to 1.0 on new video load or quiz resume).
        applyToVideo(preferredRate);
      }
    }

    function setUserSpeed(newRate) {
      if (destroyed) return preferredRate;
      preferredRate = clampSpeed(newRate);
      burstCount = 0;
      applyToVideo(preferredRate);
      if (typeof onRatePersist === 'function') {
        onRatePersist(preferredRate);
      }
      return preferredRate;
    }

    function syncExternalSpeed(newRate) {
      if (destroyed) return preferredRate;
      preferredRate = clampSpeed(newRate);
      burstCount = 0;
      applyToVideo(preferredRate);
      return preferredRate;
    }

    function getPreferredRate() {
      return preferredRate;
    }

    const events = ['loadedmetadata', 'play', 'playing'];
    for (const evt of events) {
      video.addEventListener(evt, enforceIfNeeded);
    }
    video.addEventListener('ratechange', handleRateChange);

    // Apply immediately on attach.
    applyToVideo(preferredRate);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const evt of events) {
        video.removeEventListener(evt, enforceIfNeeded);
      }
      video.removeEventListener('ratechange', handleRateChange);
    }

    return {
      setUserSpeed,
      syncExternalSpeed,
      getPreferredRate,
      enforce: enforceIfNeeded,
      destroy
    };
  }

  return Object.freeze({
    MIN_SPEED,
    MAX_SPEED,
    SPEED_STEP,
    DEFAULT_SPEED,
    SPEED_PRESETS,
    clampSpeed,
    stepSpeed,
    formatSpeed,
    isPresetSpeed,
    createSpeedController
  });
});
