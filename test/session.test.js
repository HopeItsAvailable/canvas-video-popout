'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const session = require('../src/lib/session.js');

test('createSession sanitizes playlist items and clamps activeIndex, playbackRate, and currentTime', () => {
  const s = session.createSession({
    sourceTabId: 12,
    playlist: [
      { title: 'First', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' },
      { title: 'Bad', src: 'javascript:evil()', type: 'iframe' },
      { title: 'Second', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' }
    ],
    activeIndex: 99,
    playbackRate: 5.0,
    currentTime: -10
  });

  assert.equal(s.playlist.length, 2);
  assert.equal(s.activeIndex, 1);
  assert.equal(s.playbackRate, 3.0);
  assert.equal(s.currentTime, 0);
  assert.equal(session.getActiveItem(s).title, 'Second');
  assert.equal(session.canStepBack(s), true);
  assert.equal(session.canStepNext(s), false);
});

test('navigateSession and stepSession move within bounds and reset currentTime on track switch', () => {
  const s0 = session.createSession({
    playlist: [
      { title: 'One', src: 'https://mediaplus.asu.edu/embed/1', type: 'iframe' },
      { title: 'Two', src: 'https://mediaplus.asu.edu/embed/2', type: 'iframe' },
      { title: 'Three', src: 'https://mediaplus.asu.edu/embed/3', type: 'iframe' }
    ],
    activeIndex: 0,
    currentTime: 142.5,
    hasCaptions: true,
    captionsEnabled: true
  });

  assert.equal(session.canStepBack(s0), false);
  assert.equal(session.canStepNext(s0), true);
  assert.equal(session.stepSession(s0, -1), s0);

  const s1 = session.stepSession(s0, 1);
  assert.equal(s1.activeIndex, 1);
  assert.equal(s1.currentTime, 0);
  assert.equal(s1.initialTimeConsumed, true);
  assert.equal(s1.hasCaptions, false);
  assert.equal(session.canStepBack(s1), true);
  assert.equal(session.canStepNext(s1), true);

  const s2 = session.navigateSession(s1, 2);
  assert.equal(s2.activeIndex, 2);
  assert.equal(session.canStepNext(s2), false);

  const updated = session.updateSessionPlayback(s2, {
    currentTime: 88.256,
    playbackRate: 1.75,
    hasCaptions: true,
    captionsEnabled: true
  });
  assert.equal(updated.currentTime, 88.26);
  assert.equal(updated.playbackRate, 1.75);
  assert.equal(updated.hasCaptions, true);
  assert.equal(updated.captionsEnabled, true);
});
