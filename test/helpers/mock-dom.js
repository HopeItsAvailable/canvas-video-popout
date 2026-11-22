'use strict';

class MockEventTarget {
  constructor() {
    this._listeners = new Map();
  }

  addEventListener(type, fn, opts) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    const once = Boolean(opts && typeof opts === 'object' ? opts.once : false);
    const capture = Boolean(opts === true || (opts && typeof opts === 'object' && opts.capture));
    this._listeners.get(type).push({ fn, once, capture });
  }

  removeEventListener(type, fn, opts) {
    const list = this._listeners.get(type);
    if (!list) return;
    const capture = Boolean(opts === true || (opts && typeof opts === 'object' && opts.capture));
    this._listeners.set(
      type,
      list.filter((item) => !(item.fn === fn && item.capture === capture))
    );
  }

  _invokeListeners(evt, captureOnly) {
    const list = (this._listeners.get(evt.type) || []).slice();
    for (const entry of list) {
      if (captureOnly === true && !entry.capture) continue;
      if (captureOnly === false && entry.capture) continue;
      if (entry.once) this.removeEventListener(evt.type, entry.fn, { capture: entry.capture });
      entry.fn.call(this, evt);
    }
  }

  dispatchEvent(event) {
    const evt = typeof event === 'string' ? { type: event } : { ...event };
    if (!evt.target) evt.target = this;
    evt.defaultPrevented = false;
    evt.preventDefault = () => {
      evt.defaultPrevented = true;
    };
    evt.stopPropagation = () => {
      evt._stopped = true;
    };

    const bubbleTypes = new Set([
      'keydown',
      'focusin',
      'focusout',
      'pointerdown',
      'pointermove',
      'pointerup',
      'pointercancel',
      'click'
    ]);

    if (bubbleTypes.has(evt.type)) {
      const ancestors = [];
      let cur = this.parentElement || (this.parentNode && this.parentNode.host) || null;
      while (cur) {
        ancestors.unshift(cur);
        cur = cur.parentElement || (cur.parentNode && cur.parentNode.host) || null;
      }
      if (this.ownerDocument && this.ownerDocument.defaultView) {
        ancestors.unshift(this.ownerDocument.defaultView);
      }
      for (const anc of ancestors) {
        if (evt._stopped) break;
        anc._invokeListeners(evt, true);
      }
      if (!evt._stopped) {
        this._invokeListeners(evt, true);
        if (!evt._stopped) {
          this._invokeListeners(evt, false);
        }
      }
      for (let i = ancestors.length - 1; i >= 0; i -= 1) {
        if (evt._stopped) break;
        ancestors[i]._invokeListeners(evt, false);
      }
      return !evt.defaultPrevented;
    }

    this._invokeListeners(evt, null);
    return !evt.defaultPrevented;
  }
}

class MockClassList {
  constructor(el) {
    this._el = el;
    this._set = new Set();
  }

  _syncFromAttr(val) {
    this._set = new Set(String(val || '').split(/\s+/).filter(Boolean));
  }

  _syncToAttr() {
    const joined = Array.from(this._set).join(' ');
    if (joined) {
      this._el._attrs.set('class', joined);
    } else {
      this._el._attrs.delete('class');
    }
  }

  add(...names) {
    for (const n of names) if (n) this._set.add(n);
    this._syncToAttr();
  }

  remove(...names) {
    for (const n of names) this._set.delete(n);
    this._syncToAttr();
  }

  contains(name) {
    return this._set.has(name);
  }

  toString() {
    return Array.from(this._set).join(' ');
  }
}

function splitTopLevelSelectors(selector) {
  return selector.split(',').map((s) => s.trim()).filter(Boolean);
}

function matchSimplePart(el, simple) {
  if (!el || !el.tagName) return false;
  let rest = simple.trim();
  if (!rest || rest === '*') return true;

  // Handle :not(...)
  const notMatches = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_m, inner) => {
    notMatches.push(inner.trim());
    return '';
  });

  // Attribute selectors [attr], [attr="val"], [attr^="val"]
  const attrChecks = [];
  rest = rest.replace(/\[([^\]=^]+)(?:(\^?=)["']?([^"'\]]*)["']?)?\]/g, (_m, name, op, val) => {
    attrChecks.push({ name: name.trim(), op, val });
    return '';
  });

  // ID selector #foo
  let requiredId = null;
  rest = rest.replace(/#([a-zA-Z0-9_-]+)/g, (_m, id) => {
    requiredId = id;
    return '';
  });

  // Class selectors .foo.bar
  const requiredClasses = [];
  rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_m, cls) => {
    requiredClasses.push(cls);
    return '';
  });

  const requiredTag = rest.trim().toUpperCase();
  if (requiredTag && el.tagName !== requiredTag) return false;
  if (requiredId !== null && el.id !== requiredId) return false;
  for (const cls of requiredClasses) {
    if (!el.classList.contains(cls)) return false;
  }
  for (const check of attrChecks) {
    const has = el.hasAttribute(check.name);
    if (!check.op) {
      if (!has) return false;
    } else if (check.op === '=') {
      if (!has || el.getAttribute(check.name) !== check.val) return false;
    } else if (check.op === '^=') {
      if (!has || !String(el.getAttribute(check.name)).startsWith(check.val)) return false;
    }
  }
  for (const negated of notMatches) {
    if (matchSimplePart(el, negated)) return false;
  }
  return true;
}

function matchesSelector(el, selector, scopeRoot) {
  const groups = splitTopLevelSelectors(selector);
  for (const group of groups) {
    let normalized = group.trim();
    if (normalized.startsWith(':scope >')) {
      const childSel = normalized.slice(':scope >'.length).trim();
      if (el.parentElement === scopeRoot && matchSimplePart(el, childSel)) return true;
      continue;
    }

    // Tokenize combinators ('>' and descendant whitespace)
    const tokens = [];
    const re = /\s*(>)\s*|\s+/g;
    let lastIdx = 0;
    let match;
    while ((match = re.exec(normalized)) !== null) {
      const part = normalized.slice(lastIdx, match.index).trim();
      if (part) tokens.push(part);
      tokens.push(match[1] ? '>' : ' ');
      lastIdx = re.lastIndex;
    }
    const tail = normalized.slice(lastIdx).trim();
    if (tail) tokens.push(tail);

    if (tokens.length === 0) continue;
    if (!matchSimplePart(el, tokens[tokens.length - 1])) continue;

    let cursor = el;
    let ok = true;
    for (let i = tokens.length - 2; i >= 1; i -= 2) {
      const comb = tokens[i];
      const prevSel = tokens[i - 1];
      if (comb === '>') {
        cursor = cursor.parentElement;
        if (!cursor || !matchSimplePart(cursor, prevSel)) {
          ok = false;
          break;
        }
      } else {
        let anc = cursor.parentElement;
        let found = null;
        while (anc) {
          if (matchSimplePart(anc, prevSel)) {
            found = anc;
            break;
          }
          anc = anc.parentElement;
        }
        if (!found) {
          ok = false;
          break;
        }
        cursor = found;
      }
    }
    if (ok) return true;
  }
  return false;
}

class MockElement extends MockEventTarget {
  constructor(tagName, ownerDocument) {
    super();
    this.tagName = String(tagName || 'DIV').toUpperCase();
    this.ownerDocument = ownerDocument;
    this._attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.parentElement = null;
    this.style = {};
    this.classList = new MockClassList(this);
    this._text = '';
    this.tabIndex = 0;
    this.shadowRoot = null;
    this.focused = false;
    this._rect = { width: 640, height: 360, top: 0, left: 0, right: 640, bottom: 360 };
    this._capturedPointers = new Set();
    this._captureCalls = [];

    if (this.tagName === 'VIDEO') {
      this._playbackRate = 1;
      this.defaultPlaybackRate = 1;
      this.currentTime = 0;
      this.duration = 600;
      this.readyState = 1;
      this.paused = false;
      this.ended = false;
      this.textTracks = new MockTextTrackList();
      Object.defineProperty(this, 'playbackRate', {
        get: () => this._playbackRate,
        set: (v) => {
          this._playbackRate = v;
          this.dispatchEvent({ type: 'ratechange' });
        },
        enumerable: true
      });
    }

    if (this.tagName === 'SELECT') {
      this._value = '';
      Object.defineProperty(this, 'value', {
        get: () => this._value,
        set: (v) => {
          this._value = String(v);
        },
        enumerable: true
      });
    }
  }

  get id() {
    return this._attrs.get('id') || '';
  }

  set id(v) {
    this.setAttribute('id', v);
  }

  get className() {
    return this._attrs.get('class') || '';
  }

  set className(v) {
    this.setAttribute('class', v);
  }

  get src() {
    return this._attrs.get('src') || '';
  }

  set src(v) {
    this.setAttribute('src', v);
  }

  get title() {
    return this._attrs.get('title') || '';
  }

  set title(v) {
    this.setAttribute('title', v);
  }

  get hidden() {
    return this.hasAttribute('hidden');
  }

  set hidden(v) {
    if (v) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val) {
    this.children = [];
    this._text = String(val === null || val === undefined ? '' : val);
  }

  get previousElementSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx > 0 ? this.parentNode.children[idx - 1] : null;
  }

  get options() {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }

  setAttribute(name, value) {
    const key = String(name);
    const val = String(value);
    this._attrs.set(key, val);
    if (key === 'class') this.classList._syncFromAttr(val);
  }

  getAttribute(name) {
    const key = String(name);
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }

  hasAttribute(name) {
    return this._attrs.has(String(name));
  }

  removeAttribute(name) {
    const key = String(name);
    this._attrs.delete(key);
    if (key === 'class') this.classList._syncFromAttr('');
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child);
    child.parentNode = this;
    child.parentElement = this instanceof MockShadowRoot ? null : this;
    return child;
  }

  insertBefore(newNode, refNode) {
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.children.indexOf(refNode);
    if (idx === -1) {
      return this.appendChild(newNode);
    }
    this.children.splice(idx, 0, newNode);
    newNode.parentNode = this;
    newNode.parentElement = this instanceof MockShadowRoot ? null : this;
    return newNode;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  contains(node) {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  attachShadow(init) {
    this.shadowRoot = new MockShadowRoot(this, this.ownerDocument, init && init.mode);
    return this.shadowRoot;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector, this)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getBoundingClientRect() {
    return this._rect;
  }

  setPointerCapture(pointerId) {
    this._capturedPointers.add(pointerId);
    this._captureCalls.push({ action: 'set', pointerId });
  }

  releasePointerCapture(pointerId) {
    this._capturedPointers.delete(pointerId);
    this._captureCalls.push({ action: 'release', pointerId });
  }

  hasPointerCapture(pointerId) {
    return this._capturedPointers.has(pointerId);
  }

  closest(selector) {
    let cur = this;
    while (cur && cur.tagName) {
      if (matchesSelector(cur, selector, cur.parentElement)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  focus() {
    this.focused = true;
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
    this.dispatchEvent({ type: 'focus' });
    this.dispatchEvent({ type: 'focusin' });
  }

  click() {
    this.dispatchEvent({ type: 'click' });
  }

  pause() {
    this.paused = true;
    this.dispatchEvent({ type: 'pause' });
  }

  async play() {
    this.paused = false;
    this.dispatchEvent({ type: 'play' });
  }
}

class MockShadowRoot extends MockElement {
  constructor(host, doc, mode) {
    super('#SHADOW-ROOT', doc);
    this.host = host;
    this.mode = mode || 'open';
  }
}

class MockTextTrackList extends MockEventTarget {
  constructor() {
    super();
    this._tracks = [];
  }

  get length() {
    return this._tracks.length;
  }

  addTrack(track) {
    const idx = this._tracks.length;
    this._tracks.push(track);
    this[idx] = track;
    this.dispatchEvent({ type: 'addtrack', track });
  }

  [Symbol.iterator]() {
    return this._tracks[Symbol.iterator]();
  }
}

class MockDocument extends MockEventTarget {
  constructor(url = 'https://canvas.asu.edu/courses/261700/pages/lecture-playlist') {
    super();
    this.location = new URL(url);
    this.title = 'Lecture Playlist: MapReduce';
    this.readyState = 'complete';
    this.activeElement = null;
    this.documentElement = new MockElement('HTML', this);
    this.head = new MockElement('HEAD', this);
    this.body = new MockElement('BODY', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag) {
    return new MockElement(tag, this);
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector) {
    return this.documentElement.querySelector(selector);
  }

  getElementById(id) {
    return this.querySelector(`#${id}`);
  }

  contains(node) {
    return this.documentElement.contains(node);
  }
}

function createMockWindow(url = 'https://canvas.asu.edu/courses/261700/pages/lecture-playlist') {
  const doc = new MockDocument(url);
  const win = new MockEventTarget();
  win.document = doc;
  doc.defaultView = win;
  win.location = doc.location;
  win.top = win;
  win.innerWidth = 960;
  win.innerHeight = 600;
  win.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  return { win, doc };
}

module.exports = {
  MockEventTarget,
  MockElement,
  MockShadowRoot,
  MockTextTrackList,
  MockDocument,
  createMockWindow
};
