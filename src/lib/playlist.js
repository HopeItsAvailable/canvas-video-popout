(function (root, factory) {
  'use strict';
  const urlLib =
    (typeof module === 'object' && module.exports && require('./url.js')) ||
    (root.__CVP__ && root.__CVP__.url);
  const api = factory(urlLib);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.playlist = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (urlLib) {
  'use strict';

  const GENERIC_TITLE_RE = /^(video|lecture|media|iframe|player|untitled)(\s*\d+)?$/i;
  const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const MAX_TITLE_LEN = 120;

  function cleanTitle(raw, fallback) {
    const text = String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return fallback || 'Video';
    if (text.length <= MAX_TITLE_LEN) return text;
    return text.slice(0, MAX_TITLE_LEN - 1).trimEnd() + '…';
  }

  function isGenericTitle(title) {
    return !title || GENERIC_TITLE_RE.test(String(title).trim());
  }

  function extractTracks(videoEl, baseUrl) {
    if (!videoEl || typeof videoEl.querySelectorAll !== 'function') return [];
    const trackEls = Array.from(videoEl.querySelectorAll('track'));
    const tracks = [];
    for (const track of trackEls) {
      const src = urlLib.isSafeHttpUrl(track.getAttribute('src') || track.src || '', baseUrl);
      if (!src) continue;
      tracks.push({
        src,
        kind: track.getAttribute('kind') || 'subtitles',
        srclang: track.getAttribute('srclang') || '',
        label: cleanTitle(track.getAttribute('label') || track.getAttribute('srclang') || 'Captions', 'Captions'),
        default: track.hasAttribute('default')
      });
    }
    return tracks;
  }

  function getVideoSrc(videoEl, baseUrl) {
    if (!videoEl) return null;
    const direct =
      (typeof videoEl.getAttribute === 'function' && videoEl.getAttribute('src')) ||
      videoEl.currentSrc ||
      videoEl.src ||
      '';
    const safeDirect = urlLib.isSafeHttpUrl(direct, baseUrl);
    if (safeDirect) return safeDirect;

    if (typeof videoEl.querySelectorAll === 'function') {
      const sources = Array.from(videoEl.querySelectorAll('source'));
      for (const source of sources) {
        const safeSource = urlLib.isSafeHttpUrl(
          (typeof source.getAttribute === 'function' && source.getAttribute('src')) || source.src || '',
          baseUrl
        );
        if (safeSource) return safeSource;
      }
    }
    return null;
  }

  function extractElementLabel(el) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    const candidates = [
      el.getAttribute('data-title'),
      el.getAttribute('aria-label'),
      el.getAttribute('title')
    ];
    for (const candidate of candidates) {
      const cleaned = cleanTitle(candidate, '');
      if (cleaned && !isGenericTitle(cleaned)) {
        return cleaned;
      }
    }
    return '';
  }

  function findPrecedingHeadingTitle(el, boundaryRoot) {
    let current = el;
    let depth = 0;

    while (current && current !== boundaryRoot && depth < 6) {
      let sibling = current.previousElementSibling;
      let steps = 0;
      while (sibling && steps < 4) {
        const tag = String(sibling.tagName || '').toUpperCase();
        if (HEADING_TAGS.has(tag)) {
          const text = cleanTitle(sibling.textContent, '');
          if (text) return text;
        }
        if (typeof sibling.querySelector === 'function') {
          const nestedHeading = sibling.querySelector('h1, h2, h3, h4, h5, h6');
          if (nestedHeading) {
            const text = cleanTitle(nestedHeading.textContent, '');
            if (text) return text;
          }
          if (tag === 'P' || tag === 'DIV' || tag === 'HEADER') {
            const strong = sibling.querySelector('strong, b');
            if (strong) {
              const text = cleanTitle(strong.textContent, '');
              if (text && text.length <= 100) return text;
            }
          }
        }
        sibling = sibling.previousElementSibling;
        steps += 1;
      }

      if (current.parentElement) {
        const parentTag = String(current.parentElement.tagName || '').toUpperCase();
        if (parentTag === 'FIGURE' && typeof current.parentElement.querySelector === 'function') {
          const caption = current.parentElement.querySelector('figcaption');
          if (caption) {
            const text = cleanTitle(caption.textContent, '');
            if (text) return text;
          }
        }
        const parentDataTitle = extractElementLabel(current.parentElement);
        if (parentDataTitle) return parentDataTitle;
      }

      current = current.parentElement;
      depth += 1;
    }

    return '';
  }

  function findMainContentRoot(doc) {
    if (!doc) return null;
    if (typeof doc.querySelector === 'function') {
      const selectors = [
        '#wiki_page_show .user_content',
        '#wiki_page_show',
        '.user_content',
        '#content',
        'main'
      ];
      for (const selector of selectors) {
        const found = doc.querySelector(selector);
        if (found) return found;
      }
    }
    return doc.body || doc;
  }

  function collectCanvasTabs(root, doc, baseUrl, addItem) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const tabContainers = Array.from(
      root.querySelectorAll('.enhanceable_content.tabs, .ui-tabs, [data-cvp-tabs]')
    );

    for (const container of tabContainers) {
      const tabLinks = Array.from(
        container.querySelectorAll('ul > li > a[href^="#"], [role="tab"][href^="#"], [role="tab"][aria-controls]')
      );
      for (const link of tabLinks) {
        const href = link.getAttribute('href') || '';
        const targetId = href.startsWith('#')
          ? href.slice(1)
          : link.getAttribute('aria-controls') || '';
        if (!targetId) continue;

        const panel =
          (typeof container.querySelector === 'function' &&
            container.querySelector(`[id="${targetId.replace(/"/g, '\\"')}"]`)) ||
          (doc && typeof doc.getElementById === 'function' && doc.getElementById(targetId));
        if (!panel) continue;

        const tabTitle = cleanTitle(link.textContent, '');
        const iframes = typeof panel.querySelectorAll === 'function'
          ? Array.from(panel.querySelectorAll('iframe'))
          : [];
        for (const iframe of iframes) {
          if (!urlLib.isVideoIframe(iframe, baseUrl)) continue;
          const src = urlLib.getIframeSrc(iframe, baseUrl);
          if (!src) continue;
          const label = tabTitle || extractElementLabel(iframe) || findPrecedingHeadingTitle(iframe, panel);
          addItem({ title: label, src, type: 'iframe' });
        }

        const videos = typeof panel.querySelectorAll === 'function'
          ? Array.from(panel.querySelectorAll('video'))
          : [];
        for (const video of videos) {
          const src = getVideoSrc(video, baseUrl);
          if (!src) continue;
          const label = tabTitle || extractElementLabel(video) || findPrecedingHeadingTitle(video, panel);
          addItem({ title: label, src, type: 'video', tracks: extractTracks(video, baseUrl) });
        }
      }
    }
  }

  function collectMediaElements(root, baseUrl, addItem) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const nodes = Array.from(root.querySelectorAll('iframe, video'));
    for (const node of nodes) {
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'IFRAME') {
        if (!urlLib.isVideoIframe(node, baseUrl)) continue;
        const src = urlLib.getIframeSrc(node, baseUrl);
        if (!src) continue;
        const label = findPrecedingHeadingTitle(node, root) || extractElementLabel(node);
        addItem({ title: label, src, type: 'iframe' });
      } else if (tag === 'VIDEO') {
        const src = getVideoSrc(node, baseUrl);
        if (!src) continue;
        const label = findPrecedingHeadingTitle(node, root) || extractElementLabel(node);
        addItem({ title: label, src, type: 'video', tracks: extractTracks(node, baseUrl) });
      }
    }
  }

  function collectProviderPlaylistItems(root, baseUrl, addItem) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const items = Array.from(
      root.querySelectorAll(
        '.playlist-item, [data-video-url], [data-media-url], [data-embed-url], [data-kaltura-url]'
      )
    );
    for (const item of items) {
      const rawUrl =
        item.getAttribute('data-video-url') ||
        item.getAttribute('data-media-url') ||
        item.getAttribute('data-embed-url') ||
        item.getAttribute('data-kaltura-url') ||
        item.getAttribute('href') ||
        '';
      const src = urlLib.isSafeHttpUrl(rawUrl, baseUrl);
      if (!src) continue;
      if (!urlLib.isKnownVideoHost(src) && !urlLib.isCanvasLtiVideoUrl(src)) continue;

      const titleEl =
        typeof item.querySelector === 'function'
          ? item.querySelector('.title, .playlist-item-title, h3, h4, strong, span')
          : null;
      const label =
        extractElementLabel(item) ||
        cleanTitle(titleEl ? titleEl.textContent : item.textContent, '');
      addItem({ title: label, src, type: 'iframe' });
    }
  }

  function extractPlaylist(doc, baseUrl) {
    if (!doc) return [];
    const effectiveBase = baseUrl || (doc.location && doc.location.href) || '';
    const root = findMainContentRoot(doc);
    const items = [];
    const indexByNormSrc = new Map();

    function addItem(candidate) {
      const src = urlLib.isSafeHttpUrl(candidate.src, effectiveBase);
      if (!src) return;
      const norm = urlLib.normalizeForComparison(src);
      if (!norm) return;

      const cleanCandidateTitle = cleanTitle(candidate.title, '');
      if (indexByNormSrc.has(norm)) {
        const existingIdx = indexByNormSrc.get(norm);
        const existing = items[existingIdx];
        if (isGenericTitle(existing.title) && cleanCandidateTitle && !isGenericTitle(cleanCandidateTitle)) {
          existing.title = cleanCandidateTitle;
        }
        return;
      }

      const item = {
        index: items.length,
        title: cleanCandidateTitle || `Video ${items.length + 1}`,
        src,
        type: candidate.type === 'video' ? 'video' : 'iframe'
      };
      if (Array.isArray(candidate.tracks) && candidate.tracks.length > 0) {
        item.tracks = candidate.tracks;
      }

      indexByNormSrc.set(norm, items.length);
      items.push(item);
    }

    collectCanvasTabs(root, doc, effectiveBase, addItem);
    collectMediaElements(root, effectiveBase, addItem);
    collectProviderPlaylistItems(root, effectiveBase, addItem);

    // If main content root found nothing, scan document body as fallback.
    if (items.length === 0 && doc.body && doc.body !== root) {
      collectCanvasTabs(doc.body, doc, effectiveBase, addItem);
      collectMediaElements(doc.body, effectiveBase, addItem);
      collectProviderPlaylistItems(doc.body, effectiveBase, addItem);
    }

    // Re-index and finalize fallback titles cleanly.
    return items.map((item, idx) => ({
      ...item,
      index: idx,
      title: item.title || `Video ${idx + 1}`
    }));
  }

  function formatPlaylistOptionLabel(item, total) {
    const idx = Number.isInteger(item && item.index) ? item.index + 1 : 1;
    const count = Math.max(1, Number(total) || 1);
    const title = cleanTitle(item && item.title, `Video ${idx}`);
    return `${idx}/${count}: ${title}`;
  }

  function findActiveItemIndex(items, activeSrc) {
    if (!Array.isArray(items) || items.length === 0) return 0;
    if (!activeSrc) return 0;

    for (let i = 0; i < items.length; i += 1) {
      if (items[i].src === activeSrc) return i;
    }
    for (let i = 0; i < items.length; i += 1) {
      if (urlLib.urlsMatchLoosely(items[i].src, activeSrc)) return i;
    }
    return 0;
  }

  return Object.freeze({
    cleanTitle,
    extractTracks,
    getVideoSrc,
    extractPlaylist,
    formatPlaylistOptionLabel,
    findActiveItemIndex
  });
});
