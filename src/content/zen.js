(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.zen = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const STYLE_ID = 'cvp-zen-fit-styles';
  const ROOT_CLASS = 'cvp-zen-active';
  const TARGET_CLASS = 'cvp-zen-target';
  const ANCESTOR_CLASS = 'cvp-zen-ancestor';
  const EXIT_BTN_ID = 'cvp-zen-exit-btn';

  const ZEN_CSS = `
    html.${ROOT_CLASS},
    html.${ROOT_CLASS} body {
      overflow: hidden !important;
      background: #000 !important;
    }

    html.${ROOT_CLASS} #header,
    html.${ROOT_CLASS} #left-side,
    html.${ROOT_CLASS} #right-side-wrapper,
    html.${ROOT_CLASS} .ic-app-header,
    html.${ROOT_CLASS} .ic-app-nav-toggle-and-crumbs,
    html.${ROOT_CLASS} #breadcrumbs,
    html.${ROOT_CLASS} .module-sequence-footer,
    html.${ROOT_CLASS} .ic-app-footer,
    html.${ROOT_CLASS} #mobile-header {
      display: none !important;
    }

    html.${ROOT_CLASS} .${ANCESTOR_CLASS} {
      overflow: visible !important;
      transform: none !important;
      contain: none !important;
      filter: none !important;
      position: static !important;
      z-index: auto !important;
    }

    html.${ROOT_CLASS} .${TARGET_CLASS} {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      max-width: 100vw !important;
      max-height: 100vh !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      background: #000 !important;
      z-index: 2147483630 !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
    }

    html.${ROOT_CLASS} .${TARGET_CLASS} > iframe,
    html.${ROOT_CLASS} .${TARGET_CLASS} > video {
      width: 100% !important;
      height: 100% !important;
      max-width: 100% !important;
      max-height: 100% !important;
      border: 0 !important;
      object-fit: contain !important;
      background: #000 !important;
    }

    #${EXIT_BTN_ID} {
      position: fixed;
      top: 10px;
      left: 10px;
      z-index: 2147483645;
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.25);
      border-radius: 999px;
      background: rgba(15, 18, 28, 0.88);
      color: #f4f6fb;
      padding: 6px 12px;
      font: 600 12px/1 system-ui, -apple-system, sans-serif;
      cursor: pointer;
      backdrop-filter: blur(8px);
      opacity: 0.72;
    }

    #${EXIT_BTN_ID}:hover,
    #${EXIT_BTN_ID}:focus-visible {
      opacity: 1;
      outline: 2px solid #ffc627;
      outline-offset: 2px;
    }
  `;

  function createZenController(doc, onStateChange) {
    if (!doc || !doc.documentElement) {
      throw new TypeError('createZenController requires a valid Document');
    }

    let activeTarget = null;
    let activeAncestors = [];
    let exitButton = null;

    function ensureStyleTag() {
      let style = doc.getElementById(STYLE_ID);
      if (!style) {
        style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = ZEN_CSS;
        (doc.head || doc.documentElement).appendChild(style);
      }
      return style;
    }

    function onKeyDown(event) {
      if (event.key === 'Escape' && activeTarget) {
        disable();
      }
    }

    function disable() {
      if (!activeTarget) return false;
      activeTarget.classList.remove(TARGET_CLASS);
      for (const ancestor of activeAncestors) {
        ancestor.classList.remove(ANCESTOR_CLASS);
      }
      activeAncestors = [];
      activeTarget = null;

      doc.documentElement.classList.remove(ROOT_CLASS);
      doc.removeEventListener('keydown', onKeyDown, true);

      if (exitButton && exitButton.parentNode) {
        exitButton.parentNode.removeChild(exitButton);
      }
      exitButton = null;

      if (typeof onStateChange === 'function') {
        onStateChange(false, null);
      }
      return false;
    }

    function enable(targetEl) {
      if (!targetEl) return false;
      if (activeTarget && activeTarget !== targetEl) {
        disable();
      }
      ensureStyleTag();

      // Expand the player wrapper container if target is a bare iframe/video with a small direct wrapper.
      const expandEl = targetEl;
      activeTarget = expandEl;
      activeAncestors = [];

      let parent = expandEl.parentElement;
      while (parent && parent !== doc.body && parent !== doc.documentElement) {
        parent.classList.add(ANCESTOR_CLASS);
        activeAncestors.push(parent);
        parent = parent.parentElement;
      }

      expandEl.classList.add(TARGET_CLASS);
      doc.documentElement.classList.add(ROOT_CLASS);
      doc.addEventListener('keydown', onKeyDown, true);

      if (!exitButton && doc.body) {
        exitButton = doc.createElement('button');
        exitButton.id = EXIT_BTN_ID;
        exitButton.type = 'button';
        exitButton.textContent = '✕ Exit Zen Fit (Esc)';
        exitButton.setAttribute('aria-label', 'Exit Zen Fit mode and restore Canvas layout');
        exitButton.addEventListener('click', () => disable());
        doc.body.appendChild(exitButton);
      }

      if (typeof onStateChange === 'function') {
        onStateChange(true, activeTarget);
      }
      return true;
    }

    function toggle(targetEl, forceEnable) {
      if (activeTarget && !forceEnable) {
        return disable();
      }
      return enable(targetEl);
    }

    function isActive() {
      return activeTarget !== null;
    }

    function destroy() {
      disable();
      const style = doc.getElementById(STYLE_ID);
      if (style && style.parentNode) {
        style.parentNode.removeChild(style);
      }
    }

    return {
      enable,
      disable,
      toggle,
      isActive,
      destroy
    };
  }

  return Object.freeze({
    STYLE_ID,
    ROOT_CLASS,
    TARGET_CLASS,
    ANCESTOR_CLASS,
    EXIT_BTN_ID,
    createZenController
  });
});
