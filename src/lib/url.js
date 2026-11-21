(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.__CVP__ = root.__CVP__ || {};
  root.__CVP__.url = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const VIDEO_PROVIDER_HOSTS = [
    'kaltura.com',
    'instructuremedia.com',
    'playposit.com',
    'panopto.com',
    'vimeo.com',
    'youtube.com',
    'youtube-nocookie.com',
    'mediaplus.asu.edu',
    'video.asu.edu',
    'brightcove.net',
    'echo360.org',
    'mediasite.com',
    'loom.com',
    'wistia.net'
  ];

  const ASU_VIDEO_PATH_RE = /\/(embed|play|player|media|video|kaltura|p\/\d+|lti|entry)/i;
  const VIDEO_HINT_RE = /(video|player|kaltura|mediaplus|playposit|panopto|studio|lecture|vimeo|youtube|instructuremedia|external_tools\/retrieve|media_objects_iframe)/i;

  function parseUrl(raw, baseUrl) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    } catch {
      return null;
    }
  }

  function isSafeHttpUrl(raw, baseUrl) {
    const parsed = parseUrl(raw, baseUrl);
    if (!parsed) return null;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  }

  function hostMatchesSuffix(hostname, suffix) {
    const h = String(hostname || '').toLowerCase();
    const s = String(suffix || '').toLowerCase();
    return h === s || h.endsWith('.' + s);
  }

  function isCanvasHost(urlString) {
    const parsed = parseUrl(urlString);
    if (!parsed) return false;
    const host = parsed.hostname.toLowerCase();
    if (hostMatchesSuffix(host, 'instructure.com')) return true;
    if (host === 'canvas.asu.edu') return true;
    if (host.startsWith('canvas.') && host.endsWith('.edu')) return true;
    return false;
  }

  function isCanvasLtiVideoUrl(urlString) {
    const parsed = parseUrl(urlString);
    if (!parsed) return false;
    const path = parsed.pathname.toLowerCase();
    if (path.includes('/external_tools/retrieve')) return true;
    if (path.includes('/media_objects_iframe')) return true;
    if (path.includes('/media_attachments_iframe')) return true;
    if (isCanvasHost(parsed.href) && /\/courses\/\d+\/external_tools\//.test(path)) {
      return true;
    }
    return false;
  }

  function isKnownVideoHost(urlString) {
    const parsed = parseUrl(urlString);
    if (!parsed) return false;
    const host = parsed.hostname.toLowerCase();

    for (const suffix of VIDEO_PROVIDER_HOSTS) {
      if (hostMatchesSuffix(host, suffix)) {
        return true;
      }
    }

    if (hostMatchesSuffix(host, 'asu.edu') && !isCanvasHost(parsed.href)) {
      if (ASU_VIDEO_PATH_RE.test(parsed.pathname) || host.includes('media') || host.includes('video')) {
        return true;
      }
    }

    return false;
  }

  function extractEmbeddedLtiTarget(urlString) {
    const parsed = parseUrl(urlString);
    if (!parsed) return null;
    const targetParam = parsed.searchParams.get('url') || parsed.searchParams.get('launch_url');
    if (!targetParam) return null;
    return isSafeHttpUrl(targetParam);
  }

  function normalizeForComparison(urlString) {
    const parsed = parseUrl(urlString);
    if (!parsed) return '';
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`;
  }

  const IDENTITY_QUERY_PARAMS = ['url', 'launch_url', 'id', 'v', 'entry_id', 'entryId', 'media_id', 'video_id', 'listcode'];

  function urlsMatchLoosely(urlA, urlB) {
    if (!urlA || !urlB) return false;
    const normA = normalizeForComparison(urlA);
    const normB = normalizeForComparison(urlB);
    if (!normA || !normB) return false;
    if (normA === normB) return true;

    const ltiA = extractEmbeddedLtiTarget(urlA);
    const ltiB = extractEmbeddedLtiTarget(urlB);
    if (ltiA && ltiB) return urlsMatchLoosely(ltiA, ltiB);
    if (ltiA) return urlsMatchLoosely(ltiA, urlB);
    if (ltiB) return urlsMatchLoosely(urlA, ltiB);

    const parsedA = parseUrl(urlA);
    const parsedB = parseUrl(urlB);
    if (!parsedA || !parsedB) return false;

    if (parsedA.origin.toLowerCase() === parsedB.origin.toLowerCase()) {
      const pathA = parsedA.pathname.replace(/\/+$/, '');
      const pathB = parsedB.pathname.replace(/\/+$/, '');
      if (!pathA || pathA !== pathB) return false;

      // Never treat two URLs with differing identity query params (e.g. Panopto ?id=, YouTube ?v=) as equal.
      for (const key of IDENTITY_QUERY_PARAMS) {
        const valA = parsedA.searchParams.get(key);
        const valB = parsedB.searchParams.get(key);
        if ((valA || valB) && valA !== valB) {
          return false;
        }
      }
      return true;
    }

    return false;
  }

  function getIframeSrc(iframe, baseUrl) {
    if (!iframe || typeof iframe.getAttribute !== 'function') return null;
    const raw =
      iframe.getAttribute('src') ||
      iframe.getAttribute('data-src') ||
      iframe.getAttribute('data-lazy-src') ||
      iframe.src ||
      '';
    return isSafeHttpUrl(raw, baseUrl);
  }

  function isVideoIframe(iframe, baseUrl) {
    const src = getIframeSrc(iframe, baseUrl);
    if (!src) return false;

    const widthAttr = Number(iframe.getAttribute('width'));
    const heightAttr = Number(iframe.getAttribute('height'));
    if (
      (Number.isFinite(widthAttr) && widthAttr > 0 && widthAttr < 120) ||
      (Number.isFinite(heightAttr) && heightAttr > 0 && heightAttr < 80)
    ) {
      return false;
    }

    if (isKnownVideoHost(src) || isCanvasLtiVideoUrl(src)) {
      return true;
    }

    const embedded = extractEmbeddedLtiTarget(src);
    if (embedded && isKnownVideoHost(embedded)) {
      return true;
    }

    const attrs = [
      iframe.getAttribute('title') || '',
      iframe.getAttribute('aria-label') || '',
      iframe.getAttribute('class') || '',
      iframe.getAttribute('id') || '',
      iframe.getAttribute('name') || ''
    ].join(' ');

    if (VIDEO_HINT_RE.test(attrs)) {
      return true;
    }

    const allow = (iframe.getAttribute('allow') || '').toLowerCase();
    const hasFullscreen =
      iframe.hasAttribute('allowfullscreen') ||
      allow.includes('fullscreen') ||
      allow.includes('autoplay') ||
      allow.includes('encrypted-media');

    if (hasFullscreen && VIDEO_HINT_RE.test(src)) {
      return true;
    }

    return false;
  }

  return Object.freeze({
    parseUrl,
    isSafeHttpUrl,
    hostMatchesSuffix,
    isCanvasHost,
    isCanvasLtiVideoUrl,
    isKnownVideoHost,
    extractEmbeddedLtiTarget,
    normalizeForComparison,
    urlsMatchLoosely,
    getIframeSrc,
    isVideoIframe
  });
});
