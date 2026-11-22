'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const session = require('../src/lib/session.js');

test('createSession sanitizes playlist items and clamps activeIndex and currentTime', () => {
  const s = session.createSession({
    sourceTabId: 12,
    playlist: [
      { title: 'First', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' },
      { title: 'Bad', src: 'javascript:evil()', type: 'iframe' },
      { title: 'Second', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' }
    ],
    activeIndex: 99,
    currentTime: -10
  });

  assert.equal(s.playlist.length, 2);
  assert.equal(s.activeIndex, 1);
  assert.equal(s.currentTime, 0);
  assert.equal(session.getActiveItem(s).title, 'Second');
});

test('navigateSession moves within bounds and resets currentTime on track switch', () => {
  const s0 = session.createSession({
    playlist: [
      { title: 'One', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' },
      { title: 'Two', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' },
      { title: 'Three', src: 'https://mediaplus.asu.edu/embed/3', type: 'iframe' }
    ],
    activeIndex: 0,
    currentTime: 142.5
  });

  assert.equal(session.navigateSession(s0, -1), s0);

  const s1 = session.navigateSession(s0, 1);
  assert.equal(s1.activeIndex, 1);
  assert.equal(s1.currentTime, 0);
  assert.equal(s1.initialTimeConsumed, true);

  const s2 = session.navigateSession(s1, 2);
  assert.equal(s2.activeIndex, 2);

  const updated = session.updateSessionPlayback(s2, {
    currentTime: 88.256,
    wasPlaying: true
  });
  assert.equal(updated.currentTime, 88.26);
  assert.equal(updated.wasPlaying, true);
});
