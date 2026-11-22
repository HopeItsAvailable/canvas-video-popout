(function (root, factory) {
  'use strict';
  const dragLib =
    (typeof module === 'object' && module.exports && require('../lib/drag.js')) ||
    (root.__CVP__ && root.__CVP__.drag);
  const api = factory(dragLib);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.overlay = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (dragLib) {
  'use strict';

  const OVERLAY_HOST_ATTR = 'data-cvp-overlay-host';
  const IDLE_HIDE_MS = 2600;

  const SHADOW_CSS = `
    :host {
      position: absolute;
      top: 10px;
      right: 10px;
      z-index: 2147483640;
      pointer-events: none;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 12px;
      line-height: 1;
      color-scheme: dark;
    }

    .cvp-pill {
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 6px;
      border-radius: 999px;
      background: rgba(15, 18, 28, 0.86);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      color: #f4f6fb;
      opacity: 0.96;
      max-width: calc(100vw - 24px);
      cursor: grab;
      touch-action: none;
      user-select: none;
    }

    .cvp-pill[data-dragging="true"] {
      cursor: grabbing;
      opacity: 1;
    }

    .cvp-pill[data-idle="true"]:not(:hover):not(:focus-within):not([data-dragging="true"]) {
      opacity: 0.18;
    }

    .cvp-pill[data-hidden="true"] {
      display: none;
    }

    @media (prefers-reduced-motion: no-preference) {
      .cvp-pill {
        transition: opacity 180ms ease;
      }
      .cvp-btn {
        transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
      }
    }

    .cvp-drag-handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-inline-size: 16px;
      min-block-size: 24px;
      color: rgba(244, 246, 251, 0.62);
      font-size: 13px;
      letter-spacing: -1px;
      cursor: grab;
      user-select: none;
    }

    .cvp-pill[data-dragging="true"] .cvp-drag-handle {
      cursor: grabbing;
      color: #ffd55a;
    }

    .cvp-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: #e8edf7;
      border-radius: 999px;
      min-inline-size: 24px;
      min-block-size: 24px;
      padding: 0 8px;
      font: inherit;
      font-weight: 600;
      letter-spacing: 0.01em;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      white-space: nowrap;
      user-select: none;
    }

    .cvp-btn--primary {
      background: rgba(255, 198, 39, 0.18);
      border-color: rgba(255, 198, 39, 0.45);
      color: #ffd55a;
    }

    @media (hover: hover) {
      .cvp-btn--primary:hover {
        background: rgba(255, 198, 39, 0.32);
        color: #ffe58f;
      }
    }

    .cvp-btn:focus-visible {
      outline: 2px solid #ffc627;
      outline-offset: 2px;
    }

    @media (pointer: coarse) {
      .cvp-btn {
        min-inline-size: 32px;
        min-block-size: 32px;
        padding: 0 10px;
      }
    }

    @media (forced-colors: active) {
      .cvp-pill {
        background: Canvas;
        color: CanvasText;
        border: 1px solid ButtonText;
      }
      .cvp-btn {
        color: ButtonText;
        border-color: ButtonText;
      }
    }
  `;

  function createFloatingPill(options) {
    const {
      container,
      doc = container && container.ownerDocument,
      win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null),
      initialPosition = null,
      onPopout,
      onPositionChange
    } = options || {};

    if (!container || !doc) {
      throw new TypeError('createFloatingPill requires a valid container element');
    }

    // Ensure container establishes a positioning context if statically positioned.
    let restoredPosition = null;
    if (container.style) {
      const computedPos =
        typeof getComputedStyle === 'function' ? getComputedStyle(container).position : container.style.position;
      if (!computedPos || computedPos === 'static') {
        restoredPosition = container.style.position;
        container.style.position = 'relative';
      }
    }

    const host = doc.createElement('div');
    host.setAttribute(OVERLAY_HOST_ATTR, 'true');
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = doc.createElement('style');
    styleEl.textContent = SHADOW_CSS;
    shadow.appendChild(styleEl);

    const toolbar = doc.createElement('div');
    toolbar.className = 'cvp-pill';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Canvas video pop-out controls');
    toolbar.setAttribute('data-idle', 'false');

    const dragHandle = doc.createElement('span');
    dragHandle.className = 'cvp-drag-handle';
    dragHandle.setAttribute('aria-hidden', 'true');
    dragHandle.setAttribute('title', 'Drag to move');
    dragHandle.setAttribute('data-cvp-drag-handle', 'true');
    dragHandle.textContent = '⠿';
    toolbar.appendChild(dragHandle);

    const popoutBtn = doc.createElement('button');
    popoutBtn.type = 'button';
    popoutBtn.className = 'cvp-btn cvp-btn--primary';
    popoutBtn.textContent = '⧉ Pop Out';
    popoutBtn.setAttribute('aria-label', 'Pop out video into a clean tileable window');
    popoutBtn.setAttribute('title', 'Pop out video');
    popoutBtn.setAttribute('data-cvp-action', 'popout');
    toolbar.appendChild(popoutBtn);

    shadow.appendChild(toolbar);

    let idleTimer = null;
    let destroyed = false;

    function clearIdleTimer() {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    }

    function setHidden(hidden) {
      toolbar.setAttribute('data-hidden', String(Boolean(hidden)));
    }

    function wake() {
      if (destroyed) return;
      toolbar.setAttribute('data-idle', 'false');
      clearIdleTimer();
      if (draggable && draggable.isDragging()) return;
      idleTimer = setTimeout(() => {
        if (!destroyed && (!draggable || !draggable.isDragging())) {
          toolbar.setAttribute('data-idle', 'true');
        }
      }, IDLE_HIDE_MS);
    }

    function getContainerBounds() {
      const rect = typeof container.getBoundingClientRect === 'function' ? container.getBoundingClientRect() : null;
      const isRootContainer = container === doc.body || container === doc.documentElement;
      if (!isRootContainer && rect) {
        if (rect.width <= 0 || rect.height <= 0) {
          return { width: 0, height: 0, left: 0, top: 0 };
        }
        return {
          width: rect.width,
          height: rect.height,
          left: Number.isFinite(rect.left) ? rect.left : 0,
          top: Number.isFinite(rect.top) ? rect.top : 0
        };
      }
      const vw = win && Number.isFinite(win.innerWidth) ? win.innerWidth : rect && rect.width ? rect.width : 0;
      const vh = win && Number.isFinite(win.innerHeight) ? win.innerHeight : rect && rect.height ? rect.height : 0;
      return { width: vw, height: vh, left: 0, top: 0 };
    }

    const draggable = dragLib
      ? dragLib.attachDraggable({
          target: host,
          handle: toolbar,
          win,
          getBounds: getContainerBounds,
          onDragStart: () => {
            clearIdleTimer();
            toolbar.setAttribute('data-idle', 'false');
          },
          onDragEnd: (pos) => {
            wake();
            if (typeof onPositionChange === 'function') {
              onPositionChange(pos);
            }
          }
        })
      : null;

    function applySavedPosition(pos) {
      if (!draggable || !pos || typeof pos !== 'object') return;
      if (Number.isFinite(pos.relX) && Number.isFinite(pos.relY)) {
        draggable.applyRelativePosition(pos.relX, pos.relY);
      } else if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        draggable.setPosition(pos.x, pos.y);
      }
    }

    popoutBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      wake();
      if (typeof onPopout === 'function') onPopout();
    });

    const onContainerActivity = () => wake();
    container.addEventListener('mousemove', onContainerActivity, { passive: true });
    container.addEventListener('mouseenter', onContainerActivity, { passive: true });
    toolbar.addEventListener('focusin', onContainerActivity);

    container.appendChild(host);
    if (initialPosition) {
      applySavedPosition(initialPosition);
    }
    wake();

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      clearIdleTimer();
      if (draggable) draggable.destroy();
      container.removeEventListener('mousemove', onContainerActivity);
      container.removeEventListener('mouseenter', onContainerActivity);
      toolbar.removeEventListener('focusin', onContainerActivity);
      if (host.parentNode) {
        host.parentNode.removeChild(host);
      }
      if (restoredPosition !== null && container.style) {
        container.style.position = restoredPosition;
      }
    }

    return {
      host,
      shadow,
      toolbar,
      dragHandle,
      setPosition: applySavedPosition,
      setHidden,
      wake,
      destroy
    };
  }

  return Object.freeze({
    OVERLAY_HOST_ATTR,
    createFloatingPill
  });
});
