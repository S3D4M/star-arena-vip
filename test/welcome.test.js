import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getHub } from '../lib/hub.js';
import { createWelcomeQueue, WELCOME_MS, WELCOME_QUEUE_MAX } from '../lib/welcome-queue.js';

function user(id, name) {
  return { id, displayId: name, nickname: name, avatarThumb: { urlList: ['https://p16.tiktokcdn.com/p.jpeg'] } };
}

test('member join stays a live event the welcome overlay can greet', () => {
  const hub = getHub();
  hub.resetBoard();
  const event = hub.ingest({ type: 'member', user: user('77', 'newbie') });
  assert.equal(event.t, 'join');
  assert.equal(event.name, 'newbie');
  assert.equal(event.pic, 'https://p16.tiktokcdn.com/p.jpeg');
  assert.equal(event.gained, 0);
});

test('welcome queue keeps the newest joins and drops the oldest when flooded', () => {
  const queue = createWelcomeQueue({ max: WELCOME_QUEUE_MAX });
  for (let i = 1; i <= 7; i++) {
    queue.enqueue({ id: String(i), name: 'نجم ' + i }, 1000 + i);
  }
  assert.equal(queue.size, WELCOME_QUEUE_MAX);
  assert.equal(queue.peek().id, '4');
  const shown = [];
  while (queue.size) shown.push(queue.next(2000).id);
  assert.deepEqual(shown, ['4', '5', '6', '7']);
});

test('welcome queue skips the same member during the repeat window', () => {
  const queue = createWelcomeQueue();
  queue.enqueue({ id: '77', name: 'newbie' }, 1000);
  assert.equal(queue.next(1000).id, '77');
  queue.enqueue({ id: '77', name: 'newbie' }, 1500);
  assert.equal(queue.size, 0);
  queue.enqueue({ id: '77', name: 'newbie' }, 1000 + 21000);
  assert.equal(queue.size, 1);
});

test('arena UI is open-time and greets joins in the center of the screen', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const game = readFileSync(new URL('../public/game.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/cinematic.css', import.meta.url), 'utf8');
  const audio = readFileSync(new URL('../public/audio-engine.js', import.meta.url), 'utf8');

  assert.match(html, /id="openTag">بث مفتوح/);
  assert.match(html, /id="resetArenaBtn"[^>]*>تصفير الساحة/);
  assert.match(html, /id="welcomeToast"/);
  assert.match(html, /اكبس لايك أو علّق لتدخل الصدارة!/);
  assert.doesNotMatch(html, /مدة الجولة|وقت الجولة|الجولة ١|finaleBanner|winnerOverlay|roundDuration|newRoundBtn/);

  assert.match(game, /WELCOME_QUEUE_MAX = 4/);
  assert.match(game, /WELCOME_MS = 2500/);
  assert.equal(WELCOME_MS >= 2200 && WELCOME_MS <= 2800, true);
  assert.match(game, /أهلاً بك يا /);
  assert.match(game, /enqueueWelcome\(event\)/);
  assert.match(game, /cue\('welcome'\)/);
  assert.match(game, /resetArenaBtn/);
  assert.doesNotMatch(game, /updateClock|finaleBanner|round_end|round_start|وقت الجولة/);

  assert.match(css, /\.welcome-toast\{[^}]*pointer-events:none/);
  assert.match(css, /backdrop-filter:blur\(16px\)/);
  assert.match(css, /align-items:center;justify-content:center/);
  assert.match(audio, /welcome: \(\) =>/);
});
