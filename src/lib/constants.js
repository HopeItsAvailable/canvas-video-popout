(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.constants = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const SPEED_PRESETS = Object.freeze([1, 1.25, 1.5, 1.75, 2]);
  const MIN_SPEED = 0.5;
  const MAX_SPEED = 3.0;
  const SPEED_STEP = 0.25;
  const DEFAULT_SPEED = 1.0;

  const DEFAULT_POPOUT_WIDTH = 960;
  const DEFAULT_POPOUT_HEIGHT = 600;
  const MIN_POPOUT_WIDTH = 420;
  const MIN_POPOUT_HEIGHT = 280;

  const STORAGE_KEYS = Object.freeze({
    PLAYBACK_RATE: 'cvp_playback_rate',
    WINDOW_BOUNDS: 'cvp_window_bounds',
    SESSIONS: 'cvp_sessions',
    WINDOW_MAP: 'cvp_window_map',
    TAB_NONCES: 'cvp_tab_nonces'
  });

  const MESSAGE_TYPES = Object.freeze({
    OPEN_POPOUT: 'CVP_OPEN_POPOUT',
    GET_SESSION: 'CVP_GET_SESSION',
    UPDATE_SESSION: 'CVP_UPDATE_SESSION',
    EXTRACT_PLAYLIST: 'CVP_EXTRACT_PLAYLIST',
    PAUSE_ALL: 'CVP_PAUSE_ALL',
    RESTORE_FROM_POPOUT: 'CVP_RESTORE_FROM_POPOUT',
    SET_SPEED: 'CVP_SET_SPEED',
    BROADCAST_SPEED_TO_TAB: 'CVP_BROADCAST_SPEED_TO_TAB',
    TOGGLE_CAPTIONS: 'CVP_TOGGLE_CAPTIONS',
    GET_PLAYER_STATE: 'CVP_GET_PLAYER_STATE',
    POPOUT_PLAYBACK_UPDATE: 'CVP_POPOUT_PLAYBACK_UPDATE',
    GET_FRAME_CONTEXT: 'CVP_GET_FRAME_CONTEXT',
    SUBFRAME_VIDEO_READY: 'CVP_SUBFRAME_VIDEO_READY',
    HIDE_IFRAME_PILL: 'CVP_HIDE_IFRAME_PILL',
    TOGGLE_ZEN: 'CVP_TOGGLE_ZEN',
    FOCUS_SOURCE_TAB: 'CVP_FOCUS_SOURCE_TAB',
    ACTION_POPOUT_CURRENT: 'CVP_ACTION_POPOUT_CURRENT'
  });

  const POST_MESSAGE_CHANNEL = 'cvp-frame-sync-v1';

  return Object.freeze({
    SPEED_PRESETS,
    MIN_SPEED,
    MAX_SPEED,
    SPEED_STEP,
    DEFAULT_SPEED,
    DEFAULT_POPOUT_WIDTH,
    DEFAULT_POPOUT_HEIGHT,
    MIN_POPOUT_WIDTH,
    MIN_POPOUT_HEIGHT,
    STORAGE_KEYS,
    MESSAGE_TYPES,
    POST_MESSAGE_CHANNEL
  });
});
