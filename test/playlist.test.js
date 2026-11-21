'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const playlist = require('../src/lib/playlist.js');
const { createMockWindow } = require('./helpers/mock-dom.js');

test('extractPlaylist discovers Canvas tab-based lecture playlists (.enhanceable_content.tabs)', () => {
  const { doc } = createMockWindow(
    'https://canvas.asu.edu/courses/261700/pages/lecture-playlist-data-management-in-mapreduce-systems?module_item_id=20672871'
  );
  const content = doc.createElement('div');
  content.className = 'user_content';
  const tabs = doc.createElement('div');
  tabs.className = 'enhanceable_content tabs';
  const ul = doc.createElement('ul');
  tabs.appendChild(ul);

  const tabSpecs = [
    { id: 'fragment-1', label: '1. MapReduce Overview', src: 'https://mediaplus.asu.edu/embed/mr-1' },
    { id: 'fragment-2', label: '2. Distributed File Systems', src: 'https://mediaplus.asu.edu/embed/mr-2' },
    { id: 'fragment-3', label: '3. Shuffle & Sort Quiz', src: 'https://app.playposit.com/go/listcode/mr-3' }
  ];

  for (const spec of tabSpecs) {
    const li = doc.createElement('li');
    const a = doc.createElement('a');
    a.setAttribute('href', `#${spec.id}`);
    a.textContent = spec.label;
    li.appendChild(a);
    ul.appendChild(li);

    const panel = doc.createElement('div');
    panel.id = spec.id;
    const iframe = doc.createElement('iframe');
    iframe.setAttribute('src', spec.src);
    panel.appendChild(iframe);
    tabs.appendChild(panel);
  }

  content.appendChild(tabs);
  doc.body.appendChild(content);

  const items = playlist.extractPlaylist(doc, doc.location.href);
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((i) => ({ index: i.index, title: i.title, src: i.src, type: i.type })),
    [
      { index: 0, title: '1. MapReduce Overview', src: 'https://mediaplus.asu.edu/embed/mr-1', type: 'iframe' },
      { index: 1, title: '2. Distributed File Systems', src: 'https://mediaplus.asu.edu/embed/mr-2', type: 'iframe' },
      { index: 2, title: '3. Shuffle & Sort Quiz', src: 'https://app.playposit.com/go/listcode/mr-3', type: 'iframe' }
    ]
  );

  assert.equal(playlist.formatPlaylistOptionLabel(items[1], items.length), '2/3: 2. Distributed File Systems');
  assert.equal(playlist.findActiveItemIndex(items, 'https://app.playposit.com/go/listcode/mr-3'), 2);
});

test('extractPlaylist pairs sequential headings with Canvas LTI and video iframes and deduplicates', () => {
  const { doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/week-4');
  const wiki = doc.createElement('div');
  wiki.id = 'wiki_page_show';

  const h2 = doc.createElement('h2');
  h2.textContent = 'Part A: Data Partitioning';
  wiki.appendChild(h2);

  const p1 = doc.createElement('p');
  const iframe1 = doc.createElement('iframe');
  iframe1.setAttribute(
    'src',
    '/courses/261700/external_tools/retrieve?display=borderless&url=https%3A%2F%2Fcdnapisec.kaltura.com%2Fp%2F1%2Fembed%2Fa'
  );
  p1.appendChild(iframe1);
  wiki.appendChild(p1);

  const h3 = doc.createElement('h3');
  h3.textContent = 'Part B: Combiners';
  wiki.appendChild(h3);

  const iframe2 = doc.createElement('iframe');
  iframe2.setAttribute('src', 'https://www.youtube-nocookie.com/embed/combiner123');
  wiki.appendChild(iframe2);

  // Duplicate URL should not produce a third entry
  const dup = doc.createElement('iframe');
  dup.setAttribute('src', 'https://www.youtube-nocookie.com/embed/combiner123');
  wiki.appendChild(dup);

  // Unsafe URL should be rejected
  const unsafe = doc.createElement('iframe');
  unsafe.setAttribute('src', 'javascript:alert(1)');
  wiki.appendChild(unsafe);

  doc.body.appendChild(wiki);

  const items = playlist.extractPlaylist(doc, doc.location.href);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Part A: Data Partitioning');
  assert.ok(items[0].src.startsWith('https://canvas.asu.edu/courses/261700/external_tools/retrieve'));
  assert.equal(items[1].title, 'Part B: Combiners');
  assert.equal(items[1].src, 'https://www.youtube-nocookie.com/embed/combiner123');

  // Loose LTI match correlates redirected Kaltura URL back to item 0
  assert.equal(
    playlist.findActiveItemIndex(items, 'https://cdnapisec.kaltura.com/p/1/embed/a?ks=abc'),
    0
  );
});

test('extractPlaylist captures native <video> elements with <source> and caption <track> metadata', () => {
  const { doc } = createMockWindow('https://school.instructure.com/courses/10/pages/video');
  const content = doc.createElement('div');
  content.className = 'user_content';

  const heading = doc.createElement('h3');
  heading.textContent = 'Direct Lecture Recording';
  content.appendChild(heading);

  const video = doc.createElement('video');
  const source = doc.createElement('source');
  source.setAttribute('src', 'https://cdn.instructuremedia.com/videos/lecture1.mp4');
  const track = doc.createElement('track');
  track.setAttribute('src', '/captions/en.vtt');
  track.setAttribute('kind', 'captions');
  track.setAttribute('srclang', 'en');
  track.setAttribute('label', 'English');
  track.setAttribute('default', '');
  video.appendChild(source);
  video.appendChild(track);
  content.appendChild(video);
  doc.body.appendChild(content);

  const items = playlist.extractPlaylist(doc, doc.location.href);
  assert.equal(items.length, 1);
  assert.equal(items[0].type, 'video');
  assert.equal(items[0].title, 'Direct Lecture Recording');
  assert.equal(items[0].src, 'https://cdn.instructuremedia.com/videos/lecture1.mp4');
  assert.equal(items[0].tracks.length, 1);
  assert.equal(items[0].tracks[0].src, 'https://school.instructure.com/captions/en.vtt');
  assert.equal(items[0].tracks[0].default, true);
});

test('extractPlaylist discovers ASU MediaPlus / Kaltura playlist items via data-video-url', () => {
  const { doc } = createMockWindow('https://canvas.asu.edu/courses/261700/pages/mediaplus');
  const container = doc.createElement('div');
  container.className = 'user_content';

  const item1 = doc.createElement('div');
  item1.className = 'playlist-item';
  item1.setAttribute('data-video-url', 'https://mediaplus.asu.edu/embed/vid-1');
  item1.textContent = 'Segment 1: Intro';

  const item2 = doc.createElement('div');
  item2.className = 'playlist-item';
  item2.setAttribute('data-video-url', 'https://mediaplus.asu.edu/embed/vid-2');
  item2.textContent = 'Segment 2: Fault Tolerance';

  container.appendChild(item1);
  container.appendChild(item2);
  doc.body.appendChild(container);

  const items = playlist.extractPlaylist(doc, doc.location.href);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Segment 1: Intro');
  assert.equal(items[1].title, 'Segment 2: Fault Tolerance');
});
