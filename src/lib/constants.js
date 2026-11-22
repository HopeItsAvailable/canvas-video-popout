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

  const DEFAULT_POPOUT_WIDTH = 960;
  const DEFAULT_POPOUT_HEIGHT = 600;
  const MIN_POPOUT_WIDTH = 420;
  const MIN_POPOUT_HEIGHT = 280;

  const STORAGE_KEYS = Object.freeze({
    WINDOW_BOUNDS: 'cvp_window_bounds',
    PILL_POSITION: 'cvp_pill_position',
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
    POPOUT_PLAYBACK_UPDATE: 'CVP_POPOUT_PLAYBACK_UPDATE',
    GET_FRAME_CONTEXT: 'CVP_GET_FRAME_CONTEXT',
    SUBFRAME_VIDEO_READY: 'CVP_SUBFRAME_VIDEO_READY',
    HIDE_IFRAME_PILL: 'CVP_HIDE_IFRAME_PILL',
    ACTION_POPOUT_CURRENT: 'CVP_ACTION_POPOUT_CURRENT'
  });

  const POST_MESSAGE_CHANNEL = 'cvp-frame-sync-v1';

  return Object.freeze({
    DEFAULT_POPOUT_WIDTH,
    DEFAULT_POPOUT_HEIGHT,
    MIN_POPOUT_WIDTH,
    MIN_POPOUT_HEIGHT,
    STORAGE_KEYS,
    MESSAGE_TYPES,
    POST_MESSAGE_CHANNEL
  });
});
