(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.crop = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const MIN_CROP_SIZE = 32;

  function clampNumber(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    if (max < min) return min;
    return Math.min(max, Math.max(min, n));
  }

  function formatCssNumber(value) {
    const rounded = Math.round(value * 10000) / 10000;
    return Object.is(rounded, -0) ? '0' : String(rounded);
  }

  function isValidViewport(viewport) {
    return Boolean(
      viewport &&
        Number.isFinite(viewport.width) &&
        Number.isFinite(viewport.height) &&
        viewport.width > 0 &&
        viewport.height > 0
    );
  }

  function isValidPoint(point) {
    return Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.y));
  }

  function normalizeCropRect(p1, p2, viewport) {
    if (!isValidPoint(p1) || !isValidPoint(p2) || !isValidViewport(viewport)) {
      return null;
    }

    const baseWidth = viewport.width;
    const baseHeight = viewport.height;
    const x1 = clampNumber(p1.x, 0, baseWidth);
    const y1 = clampNumber(p1.y, 0, baseHeight);
    const x2 = clampNumber(p2.x, 0, baseWidth);
    const y2 = clampNumber(p2.y, 0, baseHeight);

    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);

    if (width < MIN_CROP_SIZE || height < MIN_CROP_SIZE) {
      return null;
    }

    return {
      x,
      y,
      width,
      height,
      baseWidth,
      baseHeight
    };
  }

  function computeCropTransform(crop, viewport) {
    if (
      !crop ||
      !isValidViewport(viewport) ||
      !Number.isFinite(crop.x) ||
      !Number.isFinite(crop.y) ||
      !Number.isFinite(crop.width) ||
      !Number.isFinite(crop.height) ||
      !Number.isFinite(crop.baseWidth) ||
      !Number.isFinite(crop.baseHeight) ||
      crop.width <= 0 ||
      crop.height <= 0 ||
      crop.baseWidth <= 0 ||
      crop.baseHeight <= 0
    ) {
      return null;
    }

    const scale = Math.min(viewport.width / crop.width, viewport.height / crop.height);
    const scaledW = crop.width * scale;
    const scaledH = crop.height * scale;
    const offsetX = (viewport.width - scaledW) / 2 - crop.x * scale;
    const offsetY = (viewport.height - scaledH) / 2 - crop.y * scale;

    const clipInset = {
      top: Math.max(0, crop.y),
      right: Math.max(0, crop.baseWidth - (crop.x + crop.width)),
      bottom: Math.max(0, crop.baseHeight - (crop.y + crop.height)),
      left: Math.max(0, crop.x)
    };

    const transform = `translate(${formatCssNumber(offsetX)}px, ${formatCssNumber(offsetY)}px) scale(${formatCssNumber(scale)})`;
    const clipPath = `inset(${formatCssNumber(clipInset.top)}px ${formatCssNumber(clipInset.right)}px ${formatCssNumber(clipInset.bottom)}px ${formatCssNumber(clipInset.left)}px)`;

    return {
      scale,
      offsetX,
      offsetY,
      baseWidth: crop.baseWidth,
      baseHeight: crop.baseHeight,
      clipInset,
      transform,
      clipPath
    };
  }

  function computeShrunkWindowBounds(crop, currentWindow, viewport, minBounds) {
    if (
      !crop ||
      !currentWindow ||
      !isValidViewport(viewport) ||
      !Number.isFinite(crop.width) ||
      !Number.isFinite(crop.height) ||
      !Number.isFinite(crop.x) ||
      !Number.isFinite(crop.y) ||
      !Number.isFinite(currentWindow.width) ||
      !Number.isFinite(currentWindow.height)
    ) {
      return null;
    }

    const minW = minBounds && Number.isFinite(minBounds.width) ? Math.max(0, minBounds.width) : 0;
    const minH = minBounds && Number.isFinite(minBounds.height) ? Math.max(0, minBounds.height) : 0;

    const frameW = Math.max(0, currentWindow.width - viewport.width);
    const frameH = Math.max(0, currentWindow.height - viewport.height);

    const width = Math.max(minW, Math.round(crop.width + frameW));
    const height = Math.max(minH, Math.round(crop.height + frameH));

    const bounds = { width, height };

    if (Number.isFinite(currentWindow.left)) {
      bounds.left = Math.max(0, Math.round((currentWindow.left || 0) + crop.x));
    }
    if (Number.isFinite(currentWindow.top)) {
      bounds.top = Math.max(0, Math.round((currentWindow.top || 0) + crop.y));
    }

    return bounds;
  }

  return Object.freeze({
    MIN_CROP_SIZE,
    normalizeCropRect,
    computeCropTransform,
    computeShrunkWindowBounds
  });
});
