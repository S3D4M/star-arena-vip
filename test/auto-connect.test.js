import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsername, isValidUsername } from '../lib/normalize.js';
import {
  DEFAULT_TIKTOK_USERNAME,
  LEGACY_TIKTOK_USERNAME,
  OFFLINE_RETRY_MS,
  friendlyConnectMessage,
  isOfflineError,
  isWaitingForLiveError,
  migrateLiveUsername,
  resolveLiveUsername
} from '../lib/live-user.js';
import { createTikTokSession } from '../lib/tiktok-session.js';
import { getHub } from '../lib/hub.js';

test('default live username is prnk911 and strips @ / urls', () => {
  assert.equal(DEFAULT_TIKTOK_USERNAME, 'prnk911');
  assert.equal(LEGACY_TIKTOK_USERNAME, 'prank911');
  assert.equal(cleanUsername('@prnk911'), 'prnk911');
  assert.equal(cleanUsername('https://www.tiktok.com/@prnk911/live'), 'prnk911');
  assert.equal(resolveLiveUsername(''), 'prnk911');
  assert.equal(resolveLiveUsername('   '), 'prnk911');
  assert.equal(resolveLiveUsername('@prnk911'), 'prnk911');
  assert.equal(resolveLiveUsername('other_star'), 'other_star');
  assert.equal(resolveLiveUsername('?bad'), 'prnk911');
  assert.equal(isValidUsername(resolveLiveUsername('')), true);
});

test('legacy prank911 typo migrates to prnk911', () => {
  assert.equal(migrateLiveUsername('prank911'), 'prnk911');
  assert.equal(migrateLiveUsername('@prank911'), 'prnk911');
  assert.equal(migrateLiveUsername('https://www.tiktok.com/@prank911/live'), 'prnk911');
  assert.equal(resolveLiveUsername('prank911'), 'prnk911');
  assert.equal(resolveLiveUsername('@Prank911'), 'prnk911');
});

test('offline retry stays in the 10-15s window', () => {
  assert.equal(OFFLINE_RETRY_MS >= 10000 && OFFLINE_RETRY_MS <= 15000, true);
  assert.equal(isOfflineError('The requested user is offline'), true);
  assert.equal(isOfflineError('User is not live'), true);
  assert.equal(isOfflineError('network timeout'), false);
  assert.equal(isWaitingForLiveError('user_not_found 19881007'), true);
  assert.equal(isWaitingForLiveError('[fetchRoomIdRoute] Failed to retrieve Room ID from all sources.'), true);
  assert.match(friendlyConnectMessage('prnk911', 'Failed to retrieve Room ID'), /بانتظار بدء بث @prnk911/);
  assert.doesNotMatch(friendlyConnectMessage('prnk911', 'Failed to retrieve Room ID from Euler Stream'), /Euler|HTTP 401|fetchRoomIdRoute/);
});

test('game boots with prnk911 and auto-connects without opening the panel', () => {
  const game = readFileSync(new URL('../public/game.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(game, /DEFAULT_USERNAME = 'prnk911'/);
  assert.match(game, /LEGACY_USERNAME = 'prank911'/);
  assert.match(game, /migrateClientUsername/);
  assert.match(game, /star-arena-username/);
  assert.match(game, /connectLive\(\{ fromAuto: true \}\)/);
  assert.match(game, /resolvePageUsername/);
  assert.match(game, /autoConnectPaused = true/);
  assert.doesNotMatch(game, /if \(!saved\) \$\('setupPanel'\)\.classList\.add\('open'\)/);
  assert.match(html, /value="prnk911"/);
  assert.match(html, /placeholder="prnk911"/);
  assert.doesNotMatch(html, /prank911/);
  assert.match(html, /id="setupFab"/);
});

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createFakeConnector(script) {
  const calls = { connect: 0, disconnect: 0, users: [] };
  class FakeConnection {
    constructor(user) {
      this.user = user;
      this.handlers = new Map();
      calls.users.push(user);
    }
    on(name, fn) {
      this.handlers.set(name, fn);
    }
    async connect() {
      calls.connect += 1;
      const next = script.shift() || { error: 'The requested user is offline' };
      if (next.error) throw new Error(next.error);
      this.handlers.get('connected')?.();
    }
    disconnect() {
      calls.disconnect += 1;
    }
  }
  return {
    calls,
    loadConnector: async () => FakeConnection
  };
}

test('session waits when prnk911 is offline, then pauses retry after disconnect', async () => {
  const hub = getHub();
  hub.resetBoard();
  const fake = createFakeConnector([
    { error: 'The requested user is offline' },
    { error: 'The requested user is offline' },
    {}
  ]);
  const session = createTikTokSession({
    hub,
    loadConnector: fake.loadConnector,
    retryDelay: 40,
    enableWatchdogs: false,
    autoStart: false
  });

  const first = await session.connect('@prnk911');
  assert.equal(first.username, 'prnk911');
  assert.equal(first.live, false);
  assert.equal(first.paused, false);
  assert.equal(first.retrying, true);
  assert.match(first.message, /بانتظار بدء بث @prnk911/);
  assert.equal(fake.calls.connect, 1);

  await wait(70);
  assert.equal(fake.calls.connect >= 2, true);

  const stopped = await session.disconnect(true);
  assert.equal(stopped.paused, true);
  assert.equal(stopped.retrying, false);
  const afterStop = fake.calls.connect;
  await wait(90);
  assert.equal(fake.calls.connect, afterStop);

  const resumed = await session.connect('prnk911');
  assert.equal(resumed.paused, false);
  assert.equal(fake.calls.users.every((name) => name === 'prnk911'), true);
  await session.disconnect(true);
});

test('empty connect username falls back to prnk911', async () => {
  const fake = createFakeConnector([{ error: 'offline' }]);
  const session = createTikTokSession({
    loadConnector: fake.loadConnector,
    retryDelay: 1000,
    enableWatchdogs: false,
    autoStart: false
  });
  const state = await session.connect('');
  assert.equal(state.username, 'prnk911');
  await session.disconnect(true);
});

test('legacy connect username prank911 is remapped to prnk911', async () => {
  const fake = createFakeConnector([{ error: 'offline' }]);
  const session = createTikTokSession({
    loadConnector: fake.loadConnector,
    retryDelay: 1000,
    enableWatchdogs: false,
    autoStart: false
  });
  const state = await session.connect('prank911');
  assert.equal(state.username, 'prnk911');
  assert.equal(fake.calls.users.every((name) => name === 'prnk911'), true);
  await session.disconnect(true);
});
