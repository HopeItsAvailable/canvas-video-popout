(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.drag = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const DRAG_THRESHOLD_PX = 4;
  const DEFAULT_MARGIN_PX = 8;

  function clampNumber(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    if (max < min) return min;
    return Math.min(max, Math.max(min, n));
  }

  function clampPosition(x, y, bounds) {
    const b = bounds || {};
    const minX = Number.isFinite(b.minX) ? b.minX : 0;
    const minY = Number.isFinite(b.minY) ? b.minY : 0;
    const maxX = Number.isFinite(b.maxX) ? Math.max(minX, b.maxX) : minX;
    const maxY = Number.isFinite(b.maxY) ? Math.max(minY, b.maxY) : minY;
    return {
      x: Math.round(clampNumber(x, minX, maxX)),
      y: Math.round(clampNumber(y, minY, maxY))
    };
  }

  function parsePx(val) {
    if (typeof val !== 'string' || !val.endsWith('px')) return null;
    const n = Number.parseFloat(val);
    return Number.isFinite(n) ? n : null;
  }

  function matchesIgnore(target, ignoreSelector) {
    if (!target || !ignoreSelector) return false;
    if (typeof target.closest === 'function') {
      return Boolean(target.closest(ignoreSelector));
    }
    const tag = String(target.tagName || '').toLowerCase();
    return ignoreSelector
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .includes(tag);
  }

  function attachDraggable(options) {
    const {
      target,
      handle = target,
      win = null,
      getBounds,
      threshold = DRAG_THRESHOLD_PX,
      margin = DEFAULT_MARGIN_PX,
      ignoreSelector = 'select, option, input, textarea',
      onDragStart = null,
      onDragMove = null,
      onDragEnd = null
    } = options || {};

    if (!target || !handle) {
      throw new TypeError('attachDraggable requires target and handle elements');
    }

    let tracking = false;
    let dragging = false;
    let activePointerId = null;
    let captureTarget = null;
    let iframeShieldEl = null;
    let startClientX = 0;
    let startClientY = 0;
    let startX = 0;
    let startY = 0;
    let currentPos = null;
    let suppressNextClick = false;
    let suppressTimer = null;
    let destroyed = false;

    function computeBounds() {
      const raw = typeof getBounds === 'function' ? getBounds() : null;
      const boundsWidth = raw && Number.isFinite(raw.width) ? raw.width : 0;
      const boundsHeight = raw && Number.isFinite(raw.height) ? raw.height : 0;
      const boundsLeft = raw && Number.isFinite(raw.left) ? raw.left : 0;
      const boundsTop = raw && Number.isFinite(raw.top) ? raw.top : 0;

      const targetRect =
        typeof target.getBoundingClientRect === 'function'
          ? target.getBoundingClientRect()
          : { width: 0, height: 0, left: 0, top: 0 };
      const elWidth = Number.isFinite(targetRect.width) ? targetRect.width : 0;
      const elHeight = Number.isFinite(targetRect.height) ? targetRect.height : 0;

      const safeMargin = Math.max(0, Number(margin) || 0);
      const minX = safeMargin;
      const minY = safeMargin;
      const maxX = Math.max(minX, boundsWidth - elWidth - safeMargin);
      const maxY = Math.max(minY, boundsHeight - elHeight - safeMargin);

      return {
        minX,
        minY,
        maxX,
        maxY,
        boundsLeft,
        boundsTop,
        boundsWidth,
        boundsHeight,
        targetRect
      };
    }

    function applyPos(x, y, boundsInfo) {
      const info = boundsInfo || computeBounds();
      const clamped = clampPosition(x, y, info);
      currentPos = clamped;
      if (target.style) {
        target.style.left = `${clamped.x}px`;
        target.style.top = `${clamped.y}px`;
        target.style.right = 'auto';
        target.style.bottom = 'auto';
      }
      return clamped;
    }

    function toRelative(pos, boundsInfo) {
      const spanX = boundsInfo.maxX - boundsInfo.minX;
      const spanY = boundsInfo.maxY - boundsInfo.minY;
      return {
        relX: spanX > 0 ? clampNumber((pos.x - boundsInfo.minX) / spanX, 0, 1) : 1,
        relY: spanY > 0 ? clampNumber((pos.y - boundsInfo.minY) / spanY, 0, 1) : 0
      };
    }

    function setPosition(x, y) {
      if (destroyed) return null;
      return applyPos(x, y);
    }

    function applyRelativePosition(relX, relY) {
      if (destroyed) return null;
      const info = computeBounds();
      if (info.boundsWidth <= 0 || info.boundsHeight <= 0) return null;
      const rx = clampNumber(relX, 0, 1);
      const ry = clampNumber(relY, 0, 1);
      const x = info.minX + rx * (info.maxX - info.minX);
      const y = info.minY + ry * (info.maxY - info.minY);
      return applyPos(x, y, info);
    }

    function reclamp() {
      if (destroyed || !currentPos) return null;
      const info = computeBounds();
      if (info.boundsWidth <= 0 || info.boundsHeight <= 0) return currentPos;
      return applyPos(currentPos.x, currentPos.y, info);
    }

    function clearSuppressTimer() {
      if (suppressTimer !== null) {
        clearTimeout(suppressTimer);
        suppressTimer = null;
      }
    }

    const trackerTarget = win && typeof win.addEventListener === 'function' ? win : handle;

    function detachTrackers() {
      if (!trackerTarget || typeof trackerTarget.removeEventListener !== 'function') return;
      trackerTarget.removeEventListener('pointermove', onPointerMove);
      trackerTarget.removeEventListener('pointerup', onPointerUp);
      trackerTarget.removeEventListener('pointercancel', onPointerCancel);
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('blur', onWindowBlur);
      }
    }

    function attachIframeShield() {
      if (iframeShieldEl) return;
      const doc = (target && target.ownerDocument) || (win && win.document) || null;
      const parent = doc && (doc.head || doc.documentElement);
      if (!doc || !parent || typeof doc.createElement !== 'function') return;
      const styleEl = doc.createElement('style');
      styleEl.setAttribute('data-cvp-drag-shield', 'true');
      styleEl.textContent = 'iframe { pointer-events: none !important; }';
      parent.appendChild(styleEl);
      iframeShieldEl = styleEl;
    }

    function removeIframeShield() {
      if (!iframeShieldEl) return;
      if (iframeShieldEl.parentNode) {
        iframeShieldEl.parentNode.removeChild(iframeShieldEl);
      }
      iframeShieldEl = null;
    }

    function releaseCapture(pointerId) {
      const el = captureTarget;
      captureTarget = null;
      if (
        el &&
        typeof el.releasePointerCapture === 'function' &&
        pointerId !== undefined &&
        pointerId !== null &&
        (typeof el.hasPointerCapture !== 'function' || el.hasPointerCapture(pointerId))
      ) {
        try {
          el.releasePointerCapture(pointerId);
        } catch {
          // Ignore pointer capture release errors.
        }
      }
    }

    function finishTracking(pointerId, suppressClick) {
      tracking = false;
      detachTrackers();
      removeIframeShield();
      releaseCapture(pointerId !== undefined && pointerId !== null ? pointerId : activePointerId);

      if (dragging) {
        dragging = false;
        target.removeAttribute('data-dragging');
        if (handle !== target) {
          handle.removeAttribute('data-dragging');
        }

        if (suppressClick) {
          suppressNextClick = true;
          clearSuppressTimer();
          suppressTimer = setTimeout(() => {
            suppressNextClick = false;
            suppressTimer = null;
          }, 120);
        }

        if (typeof onDragEnd === 'function' && currentPos) {
          const info = computeBounds();
          const rel = toRelative(currentPos, info);
          onDragEnd({ x: currentPos.x, y: currentPos.y, relX: rel.relX, relY: rel.relY });
        }
      }

      activePointerId = null;
    }

    function onPointerDown(event) {
      if (destroyed) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (matchesIgnore(event.target, ignoreSelector)) return;

      const pid = event.pointerId !== undefined ? event.pointerId : 1;
      if (tracking) {
        if (pid !== activePointerId) return;
        finishTracking(activePointerId, false);
      }

      const info = computeBounds();
      const styleLeft = target.style ? parsePx(target.style.left) : null;
      const styleTop = target.style ? parsePx(target.style.top) : null;

      startX =
        styleLeft !== null
          ? styleLeft
          : Number.isFinite(info.targetRect.left)
            ? info.targetRect.left - info.boundsLeft
            : info.minX;
      startY =
        styleTop !== null
          ? styleTop
          : Number.isFinite(info.targetRect.top)
            ? info.targetRect.top - info.boundsTop
            : info.minY;

      startClientX = Number(event.clientX) || 0;
      startClientY = Number(event.clientY) || 0;
      activePointerId = pid;
      tracking = true;
      dragging = false;
      attachIframeShield();

      // Capture on the pressed element immediately so fast drags onto an underlying
      // cross-origin iframe never lose pointermove before crossing the drag threshold,
      // while preserving normal button click targeting on sub-threshold pointerup.
      const captureEl =
        event.target && typeof event.target.setPointerCapture === 'function' ? event.target : handle;
      if (captureEl && typeof captureEl.setPointerCapture === 'function' && event.pointerId !== undefined) {
        try {
          captureEl.setPointerCapture(event.pointerId);
          captureTarget = captureEl;
        } catch {
          // Ignore synthetic or unsupported pointer capture errors.
        }
      }

      if (trackerTarget && typeof trackerTarget.addEventListener === 'function') {
        trackerTarget.addEventListener('pointermove', onPointerMove);
        trackerTarget.addEventListener('pointerup', onPointerUp);
        trackerTarget.addEventListener('pointercancel', onPointerCancel);
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('blur', onWindowBlur);
      }
    }

    function onPointerMove(event) {
      if (destroyed || !tracking) return;
      const pid = event.pointerId !== undefined ? event.pointerId : 1;
      if (pid !== activePointerId) return;
      if (event.buttons === 0) {
        finishTracking(event.pointerId, false);
        return;
      }

      const clientX = Number(event.clientX) || 0;
      const clientY = Number(event.clientY) || 0;
      const dx = clientX - startClientX;
      const dy = clientY - startClientY;

      if (!dragging) {
        if (dx * dx + dy * dy < threshold * threshold) {
          return;
        }
        dragging = true;
        target.setAttribute('data-dragging', 'true');
        if (handle !== target) {
          handle.setAttribute('data-dragging', 'true');
        }
        if (typeof onDragStart === 'function') {
          onDragStart();
        }
      }

      if (typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
      const next = applyPos(startX + dx, startY + dy);
      if (typeof onDragMove === 'function') {
        onDragMove(next);
      }
    }

    function onPointerUp(event) {
      if (destroyed || !tracking) return;
      const pid = event.pointerId !== undefined ? event.pointerId : 1;
      if (pid !== activePointerId) return;
      finishTracking(event.pointerId, true);
    }

    function onPointerCancel(event) {
      if (destroyed || !tracking) return;
      const pid = event.pointerId !== undefined ? event.pointerId : 1;
      if (pid !== activePointerId) return;
      finishTracking(event.pointerId, false);
    }

    function onWindowBlur() {
      if (destroyed || !tracking) return;
      finishTracking(activePointerId, false);
    }

    function onClickCapture(event) {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      clearSuppressTimer();
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
    }

    handle.addEventListener('pointerdown', onPointerDown);
    handle.addEventListener('click', onClickCapture, true);

    const onResize = () => reclamp();
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('resize', onResize, { passive: true });
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      const pid = activePointerId;
      tracking = false;
      dragging = false;
      activePointerId = null;
      removeIframeShield();
      releaseCapture(pid);
      clearSuppressTimer();
      detachTrackers();
      handle.removeEventListener('pointerdown', onPointerDown);
      handle.removeEventListener('click', onClickCapture, true);
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('resize', onResize);
      }
      target.removeAttribute('data-dragging');
      if (handle !== target) {
        handle.removeAttribute('data-dragging');
      }
    }

    return {
      setPosition,
      applyRelativePosition,
      reclamp,
      isDragging: () => dragging,
      destroy
    };
  }

  return Object.freeze({
    DRAG_THRESHOLD_PX,
    DEFAULT_MARGIN_PX,
    clampPosition,
    attachDraggable
  });
});
