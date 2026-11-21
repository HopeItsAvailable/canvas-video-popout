'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const urlLib = require('../src/lib/url.js');
const { MockElement } = require('./helpers/mock-dom.js');

test('isSafeHttpUrl accepts http/https and rejects unsafe schemes', () => {
  assert.equal(
    urlLib.isSafeHttpUrl('https://canvas.asu.edu/courses/261700/pages/lecture'),
    'https://canvas.asu.edu/courses/261700/pages/lecture'
  );
  assert.equal(
    urlLib.isSafeHttpUrl('/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fembed%2F1', 'https://canvas.asu.edu/'),
    'https://canvas.asu.edu/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fmediaplus.asu.edu%2Fembed%2F1'
  );
  assert.equal(urlLib.isSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(urlLib.isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(urlLib.isSafeHttpUrl('about:blank'), null);
  assert.equal(urlLib.isSafeHttpUrl(''), null);
});

test('host detection recognizes Canvas, ASU MediaPlus, Kaltura, Studio, PlayPosit, Panopto, YouTube, Vimeo', () => {
  assert.equal(urlLib.isCanvasHost('https://canvas.asu.edu/courses/261700'), true);
  assert.equal(urlLib.isCanvasHost('https://school.instructure.com/courses/1'), true);
  assert.equal(urlLib.isCanvasHost('https://example.com/courses/1'), false);

  assert.equal(urlLib.isKnownVideoHost('https://mediaplus.asu.edu/embed/123'), true);
  assert.equal(urlLib.isKnownVideoHost('https://cdnapisec.kaltura.com/p/1/embedIframeJs'), true);
  assert.equal(urlLib.isKnownVideoHost('https://asu.instructuremedia.com/lti/launch'), true);
  assert.equal(urlLib.isKnownVideoHost('https://app.playposit.com/go/listcode/123'), true);
  assert.equal(urlLib.isKnownVideoHost('https://asu.hosted.panopto.com/Panopto/Pages/Embed.aspx'), true);
  assert.equal(urlLib.isKnownVideoHost('https://player.vimeo.com/video/12345'), true);
  assert.equal(urlLib.isKnownVideoHost('https://www.youtube-nocookie.com/embed/abc'), true);
  assert.equal(urlLib.isKnownVideoHost('https://docs.google.com/document/d/1'), false);
});

test('extractEmbeddedLtiTarget and urlsMatchLoosely correlate Canvas LTI retrieve URLs with redirected player URLs', () => {
  const ltiUrl =
    'https://canvas.asu.edu/courses/261700/external_tools/retrieve?display=borderless&url=https%3A%2F%2Fmediaplus.asu.edu%2Flti%2Fvideo%2F42';
  const targetUrl = 'https://mediaplus.asu.edu/lti/video/42?token=xyz';

  assert.equal(urlLib.extractEmbeddedLtiTarget(ltiUrl), 'https://mediaplus.asu.edu/lti/video/42');
  assert.equal(urlLib.urlsMatchLoosely(ltiUrl, targetUrl), true);
  assert.equal(urlLib.urlsMatchLoosely(ltiUrl, 'https://mediaplus.asu.edu/lti/video/99'), false);

  // Two distinct LTI retrieve URLs on the same Canvas path must NOT match each other
  const ltiUrl2 =
    'https://canvas.asu.edu/courses/261700/external_tools/retrieve?display=borderless&url=https%3A%2F%2Fmediaplus.asu.edu%2Flti%2Fvideo%2F99';
  assert.equal(urlLib.urlsMatchLoosely(ltiUrl, ltiUrl2), false);

  // Distinct query-keyed Panopto / YouTube embeds must NOT match each other
  assert.equal(
    urlLib.urlsMatchLoosely(
      'https://asu.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=aaa',
      'https://asu.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=bbb'
    ),
    false
  );
  assert.equal(
    urlLib.urlsMatchLoosely(
      'https://asu.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=aaa&autoplay=true',
      'https://asu.hosted.panopto.com/Panopto/Pages/Embed.aspx?id=aaa'
    ),
    true
  );
});

test('isVideoIframe filters out tiny tracking frames and recognizes video embeds', () => {
  const validIframe = new MockElement('IFRAME');
  validIframe.setAttribute('src', 'https://mediaplus.asu.edu/embed/lecture-1');
  validIframe.setAttribute('width', '640');
  validIframe.setAttribute('height', '360');
  assert.equal(urlLib.isVideoIframe(validIframe, 'https://canvas.asu.edu/'), true);

  const tracker = new MockElement('IFRAME');
  tracker.setAttribute('src', 'https://mediaplus.asu.edu/pixel');
  tracker.setAttribute('width', '1');
  tracker.setAttribute('height', '1');
  assert.equal(urlLib.isVideoIframe(tracker, 'https://canvas.asu.edu/'), false);

  const ltiIframe = new MockElement('IFRAME');
  ltiIframe.setAttribute('src', '/courses/261700/external_tools/retrieve?url=https%3A%2F%2Fapp.playposit.com%2Fembed%2F1');
  assert.equal(urlLib.isVideoIframe(ltiIframe, 'https://canvas.asu.edu/'), true);

  const plainDoc = new MockElement('IFRAME');
  plainDoc.setAttribute('src', 'https://example.org/syllabus.pdf');
  assert.equal(urlLib.isVideoIframe(plainDoc, 'https://canvas.asu.edu/'), false);
});
