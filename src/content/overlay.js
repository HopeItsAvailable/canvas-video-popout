(function (root, factory) {
  'use strict';
  const speedLib =
    (typeof module === 'object' && module.exports && require('../lib/speed.js')) ||
    (root.__CVP__ && root.__CVP__.speed);
  const api = factory(speedLib);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.overlay = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (speedLib) {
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
      flex-wrap: wrap;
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
    }

    .cvp-pill[data-idle="true"]:not(:hover):not(:focus-within) {
      opacity: 0.18;
    }

    .cvp-pill[data-hidden="true"] {
      display: none;
    }

    @media (prefers-reduced-motion: no-preference) {
      .cvp-pill {
        transition: opacity 180ms ease, transform 180ms ease;
      }
      .cvp-btn {
        transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
      }
    }

    .cvp-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }

    .cvp-sep {
      display: inline-block;
      width: 0;
      height: 16px;
      border-left: 1px solid rgba(255, 255, 255, 0.22);
      margin: 0 2px;
    }

    .cvp-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: #e8edf7;
      border-radius: 999px;
      min-inline-size: 24px;
      min-block-size: 24px;
      padding: 0 7px;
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

    .cvp-btn[aria-pressed="true"] {
      background: #ffc627;
      border-color: #ffe082;
      color: #121520;
    }

    .cvp-btn[aria-disabled="true"] {
      opacity: 0.42;
      cursor: default;
    }

    @media (hover: hover) {
      .cvp-btn:hover:not([aria-disabled="true"]) {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }
      .cvp-btn--primary:hover:not([aria-disabled="true"]) {
        background: rgba(255, 198, 39, 0.32);
        color: #ffe58f;
      }
      .cvp-btn[aria-pressed="true"]:hover:not([aria-disabled="true"]) {
        background: #ffd24d;
        color: #0d1018;
      }
    }

    .cvp-btn:focus-visible {
      outline: 2px solid #ffc627;
      outline-offset: 2px;
    }

    .cvp-badge {
      padding: 0 6px;
      min-block-size: 24px;
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      background: rgba(255, 198, 39, 0.2);
      border: 1px solid rgba(255, 198, 39, 0.45);
      color: #ffd55a;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }

    .cvp-badge[hidden],
    .cvp-btn[hidden] {
      display: none;
    }

    .cvp-sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    @media (pointer: coarse) {
      .cvp-btn {
        min-inline-size: 32px;
        min-block-size: 32px;
        padding: 0 9px;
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
      .cvp-btn[aria-pressed="true"] {
        background: Highlight;
        color: HighlightText;
        border-color: Highlight;
      }
      .cvp-sep {
        border-left-color: ButtonText;
      }
    }
  `;

  function wireToolbarRovingTabindex(toolbarEl) {
    const supportsFocusgroup =
      typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;
    if (supportsFocusgroup) return () => {};

    function getItems() {
      return Array.from(toolbarEl.querySelectorAll('button:not([hidden])'));
    }

    function initTabIndexes() {
      const items = getItems();
      const hasZero = items.some((b) => b.tabIndex === 0);
      items.forEach((b, idx) => {
        b.tabIndex = hasZero ? (b.tabIndex === 0 ? 0 : -1) : idx === 0 ? 0 : -1;
      });
    }

    initTabIndexes();

    function onFocusIn(event) {
      const items = getItems();
      if (!items.includes(event.target)) return;
      items.forEach((b) => {
        b.tabIndex = b === event.target ? 0 : -1;
      });
    }

    function onKeyDown(event) {
      const items = getItems();
      if (items.length === 0) return;
      const currentIdx = items.indexOf(event.target);
      if (currentIdx === -1) return;

      const isRtl =
        typeof getComputedStyle === 'function' &&
        getComputedStyle(toolbarEl).direction === 'rtl';

      let nextIdx = -1;
      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + (isRtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx + (isRtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      } else {
        return;
      }

      event.preventDefault();
      const nextEl = items[nextIdx];
      items.forEach((b) => {
        b.tabIndex = b === nextEl ? 0 : -1;
      });
      nextEl.focus();
    }

    toolbarEl.addEventListener('focusin', onFocusIn);
    toolbarEl.addEventListener('keydown', onKeyDown);

    return () => {
      toolbarEl.removeEventListener('focusin', onFocusIn);
      toolbarEl.removeEventListener('keydown', onKeyDown);
    };
  }

  function makeButton(doc, opts) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = opts.className ? `cvp-btn ${opts.className}` : 'cvp-btn';
    btn.textContent = opts.text;
    if (opts.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel);
    if (opts.title) btn.setAttribute('title', opts.title);
    if (opts.pressed !== undefined) btn.setAttribute('aria-pressed', String(Boolean(opts.pressed)));
    if (opts.dataAttr) btn.setAttribute(opts.dataAttr.name, opts.dataAttr.value);
    return btn;
  }

  function createFloatingPill(options) {
    const {
      container,
      doc = container && container.ownerDocument,
      initialRate = 1.0,
      hasCaptions = false,
      captionsEnabled = false,
      zenActive = false,
      showZenButton = true,
      onPopout,
      onZenToggle,
      onSpeedChange,
      onCaptionsToggle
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
    toolbar.setAttribute('focusgroup', 'toolbar wrap');
    toolbar.setAttribute('aria-label', 'Canvas video controls');
    toolbar.setAttribute('data-idle', 'false');

    // Window actions group
    const actionGroup = doc.createElement('div');
    actionGroup.className = 'cvp-group';
    actionGroup.setAttribute('role', 'group');
    actionGroup.setAttribute('aria-label', 'Pop-out actions');

    const popoutBtn = makeButton(doc, {
      text: '⧉ Pop Out',
      ariaLabel: 'Pop out video into a clean tileable window',
      title: 'Pop out video',
      className: 'cvp-btn--primary',
      dataAttr: { name: 'data-cvp-action', value: 'popout' }
    });
    actionGroup.appendChild(popoutBtn);

    let zenBtn = null;
    if (showZenButton) {
      zenBtn = makeButton(doc, {
        text: '⛶ Zen Fit',
        ariaLabel: 'Toggle full-viewport Zen Fit mode on Canvas page',
        title: 'Zen Fit (expand video in tab)',
        pressed: zenActive,
        dataAttr: { name: 'data-cvp-action', value: 'zen' }
      });
      actionGroup.appendChild(zenBtn);
    }

    toolbar.appendChild(actionGroup);

    const sep1 = doc.createElement('span');
    sep1.className = 'cvp-sep';
    sep1.setAttribute('role', 'separator');
    sep1.setAttribute('aria-orientation', 'vertical');
    toolbar.appendChild(sep1);

    // Speed controls group
    const speedGroup = doc.createElement('div');
    speedGroup.className = 'cvp-group';
    speedGroup.setAttribute('role', 'group');
    speedGroup.setAttribute('aria-label', 'Playback speed');

    const stepDownBtn = makeButton(doc, {
      text: '−',
      ariaLabel: 'Decrease playback speed by 0.25x',
      title: 'Decrease speed (-0.25x)',
      dataAttr: { name: 'data-cvp-action', value: 'speed-down' }
    });
    speedGroup.appendChild(stepDownBtn);

    const presets = speedLib ? speedLib.SPEED_PRESETS : [1, 1.25, 1.5, 1.75, 2];
    const presetButtons = new Map();
    for (const rate of presets) {
      const label = speedLib ? speedLib.formatSpeed(rate) : `${rate}x`;
      const btn = makeButton(doc, {
        text: label,
        ariaLabel: `Set playback speed to ${label}`,
        title: `Playback speed ${label}`,
        pressed: false,
        dataAttr: { name: 'data-cvp-speed', value: String(rate) }
      });
      presetButtons.set(rate, btn);
      speedGroup.appendChild(btn);
    }

    const customBadge = doc.createElement('span');
    customBadge.className = 'cvp-badge';
    customBadge.hidden = true;
    customBadge.setAttribute('aria-label', 'Current playback speed');
    speedGroup.appendChild(customBadge);

    const stepUpBtn = makeButton(doc, {
      text: '+',
      ariaLabel: 'Increase playback speed by 0.25x',
      title: 'Increase speed (+0.25x)',
      dataAttr: { name: 'data-cvp-action', value: 'speed-up' }
    });
    speedGroup.appendChild(stepUpBtn);

    toolbar.appendChild(speedGroup);

    // Caption toggle button (shown when captions/tracks exist)
    const ccSep = doc.createElement('span');
    ccSep.className = 'cvp-sep';
    ccSep.setAttribute('role', 'separator');
    ccSep.setAttribute('aria-orientation', 'vertical');

    const ccBtn = makeButton(doc, {
      text: 'CC',
      ariaLabel: 'Toggle closed captions',
      title: 'Toggle closed captions',
      pressed: captionsEnabled,
      dataAttr: { name: 'data-cvp-action', value: 'captions' }
    });

    toolbar.appendChild(ccSep);
    toolbar.appendChild(ccBtn);

    const statusLive = doc.createElement('p');
    statusLive.className = 'cvp-sr-only';
    statusLive.setAttribute('role', 'status');
    statusLive.setAttribute('aria-live', 'polite');

    shadow.appendChild(toolbar);
    shadow.appendChild(statusLive);

    let currentRate = speedLib ? speedLib.clampSpeed(initialRate) : 1.0;
    let idleTimer = null;
    let destroyed = false;

    function announce(text) {
      statusLive.textContent = text;
    }

    function updateSpeedUI(rate) {
      currentRate = speedLib ? speedLib.clampSpeed(rate) : Number(rate) || 1;
      let matchedPreset = false;
      for (const [presetRate, btn] of presetButtons.entries()) {
        const isActive = Math.abs(presetRate - currentRate) < 0.001;
        btn.setAttribute('aria-pressed', String(isActive));
        if (isActive) matchedPreset = true;
      }

      if (!matchedPreset) {
        customBadge.textContent = speedLib ? speedLib.formatSpeed(currentRate) : `${currentRate}x`;
        customBadge.hidden = false;
      } else {
        customBadge.hidden = true;
      }

      const minSpeed = speedLib ? speedLib.MIN_SPEED : 0.5;
      const maxSpeed = speedLib ? speedLib.MAX_SPEED : 3.0;
      stepDownBtn.setAttribute('aria-disabled', String(currentRate <= minSpeed + 0.001));
      stepUpBtn.setAttribute('aria-disabled', String(currentRate >= maxSpeed - 0.001));
    }

    function updateCaptionsUI(available, enabled) {
      const show = Boolean(available);
      ccBtn.hidden = !show;
      ccSep.style.display = show ? '' : 'none';
      ccBtn.setAttribute('aria-pressed', String(Boolean(enabled)));
    }

    function updateZenUI(active) {
      if (zenBtn) {
        zenBtn.setAttribute('aria-pressed', String(Boolean(active)));
      }
    }

    function setHidden(hidden) {
      toolbar.setAttribute('data-hidden', String(Boolean(hidden)));
    }

    function wake() {
      if (destroyed) return;
      toolbar.setAttribute('data-idle', 'false');
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        if (!destroyed) {
          toolbar.setAttribute('data-idle', 'true');
        }
      }, IDLE_HIDE_MS);
    }

    function emitSpeed(nextRate) {
      const clamped = speedLib ? speedLib.clampSpeed(nextRate) : nextRate;
      updateSpeedUI(clamped);
      announce(`Speed ${speedLib ? speedLib.formatSpeed(clamped) : clamped + 'x'}`);
      if (typeof onSpeedChange === 'function') {
        onSpeedChange(clamped);
      }
    }

    popoutBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      wake();
      if (typeof onPopout === 'function') onPopout();
    });

    if (zenBtn) {
      zenBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        wake();
        if (typeof onZenToggle === 'function') onZenToggle();
      });
    }

    stepDownBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      wake();
      if (stepDownBtn.getAttribute('aria-disabled') === 'true') return;
      const next = speedLib ? speedLib.stepSpeed(currentRate, -speedLib.SPEED_STEP) : currentRate - 0.25;
      emitSpeed(next);
    });

    stepUpBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      wake();
      if (stepUpBtn.getAttribute('aria-disabled') === 'true') return;
      const next = speedLib ? speedLib.stepSpeed(currentRate, speedLib.SPEED_STEP) : currentRate + 0.25;
      emitSpeed(next);
    });

    for (const [presetRate, btn] of presetButtons.entries()) {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        wake();
        emitSpeed(presetRate);
      });
    }

    ccBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      wake();
      if (typeof onCaptionsToggle === 'function') {
        const nextEnabled = onCaptionsToggle();
        if (typeof nextEnabled === 'boolean') {
          ccBtn.setAttribute('aria-pressed', String(nextEnabled));
          announce(nextEnabled ? 'Captions on' : 'Captions off');
        }
      }
    });

    const onContainerActivity = () => wake();
    container.addEventListener('mousemove', onContainerActivity, { passive: true });
    container.addEventListener('mouseenter', onContainerActivity, { passive: true });
    toolbar.addEventListener('focusin', onContainerActivity);

    const teardownRoving = wireToolbarRovingTabindex(toolbar);

    updateSpeedUI(currentRate);
    updateCaptionsUI(hasCaptions, captionsEnabled);
    updateZenUI(zenActive);

    container.appendChild(host);
    wake();

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      teardownRoving();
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
      updateSpeedUI,
      updateCaptionsUI,
      updateZenUI,
      setHidden,
      wake,
      destroy
    };
  }

  return Object.freeze({
    OVERLAY_HOST_ATTR,
    wireToolbarRovingTabindex,
    createFloatingPill
  });
});
