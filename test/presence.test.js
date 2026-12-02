// The open panel's presence watch and heartbeat (src/panel/presence.js) on a
// fake clock with fake timers: when it asks the background to check the
// account, and that a quiet, hidden or signed-out panel schedules nothing.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createPresence, HEARTBEAT_MS, IDLE_MS, CHECK_FLOOR_MS, SIGNS } from '../src/panel/presence.js';

/** A clock, timers that run only when the clock is moved, and the panel's surroundings. */
function bench({ reply = () => ({ sent: true, ok: true }) } = {}) {
  const start = 1_800_000_000_000;
  const env = { t: start, visible: true, online: true, checks: [], timers: new Map(), next: 1 };
  env.presence = createPresence({
    check: (reason) => {
      env.checks.push({ reason, at: env.t - start });
      return reply(env);
    },
    now: () => env.t,
    setTimer: (fn, ms) => {
      const id = env.next++;
      env.timers.set(id, { at: env.t + ms, fn });
      return id;
    },
    clearTimer: (id) => env.timers.delete(id),
    visible: () => env.visible,
    online: () => env.online,
  });
  /** Move the clock forward by `ms`, running every timer that falls due on the way, in order. */
  env.advance = (ms) => {
    const end = env.t + ms;
    for (;;) {
      let due = null;
      for (const [id, timer] of env.timers) if (timer.at <= end && (!due || timer.at < due.timer.at)) due = { id, timer };
      if (!due) break;
      env.timers.delete(due.id);
      env.t = due.timer.at;
      due.timer.fn();
    }
    env.t = end;
  };
  /** Move the clock to `seconds` after the start. */
  env.at = (seconds) => env.advance(start + seconds * 1000 - env.t);
  /** The checks asked for since the last call, as "reason@seconds". */
  env.asked = () => env.checks.splice(0).map((c) => `${c.reason}@${c.at / 1000}`);
  return env;
}

const flush = () => new Promise((r) => setImmediate(r));
const ticks = (from, to) => Array.from({ length: (to - from) / 20 + 1 }, (_, i) => `tick@${from + i * 20}`);

/** Opened and signed in at second 0, as the panel does it: the account was just read. */
function openSignedIn(options) {
  const env = bench(options);
  env.presence.sign('open');
  env.presence.setSignedIn(true);
  return env;
}

describe('the open panel’s presence and heartbeat', () => {
  test('signed out: no sign, no visibility change, no time sends anything, and no timer is set', () => {
    const env = bench();
    for (const kind of SIGNS) env.presence.sign(kind);
    env.visible = false;
    env.presence.visibilityChanged();
    env.visible = true;
    env.presence.visibilityChanged();
    env.advance(10 * 60 * 1000);
    assert.deepEqual(env.asked(), []);
    assert.equal(env.timers.size, 0);
    assert.equal(env.presence.pending(), false);
  });

  test('signed in: every 20 seconds while visible and used; stops by itself 5 minutes after the last sign, leaving no timer', () => {
    const env = openSignedIn();
    assert.deepEqual(env.asked(), [], 'the account was read as the panel opened');
    assert.equal(env.timers.size, 1);
    env.advance(HEARTBEAT_MS);
    assert.deepEqual(env.asked(), ['tick@20']);
    env.advance(IDLE_MS);
    // The tick due at 300 s finds the last sign 5 minutes old and stops.
    assert.deepEqual(env.asked(), ticks(40, 280));
    assert.equal(env.presence.pending(), false);
    assert.equal(env.timers.size, 0, 'a quiet panel schedules nothing');
    env.advance(60 * 60 * 1000);
    assert.deepEqual(env.asked(), []);
  });

  test('the person turning to the panel (pointer in, focus) checks at once, at most every 5 seconds; moves and keys send nothing then', () => {
    const env = openSignedIn();
    env.presence.sign('enter');
    assert.deepEqual(env.asked(), [], 'within 5 seconds of the last check');
    env.at(6);
    env.presence.sign('enter');
    env.presence.sign('focus');
    env.at(7);
    env.presence.sign('focus');
    assert.deepEqual(env.asked(), ['sign@6']);
    env.at(7 + CHECK_FLOOR_MS / 1000 + 5);
    env.presence.sign('focus');
    assert.deepEqual(env.asked(), ['sign@17']);
    for (let i = 0; i < 30; i++) {
      env.advance(500);
      env.presence.sign('move');
      env.presence.sign('key');
    }
    // 15 seconds of moves and keys: only the heartbeat's tick, 20 seconds after the last check.
    assert.deepEqual(env.asked(), []);
    env.at(37);
    assert.deepEqual(env.asked(), ['tick@37'], 'the cadence follows the last check');
    assert.equal(env.timers.size, 1, 'one timer, never two');
  });

  test('moves and keys keep it going; once stopped, they start it again on its own clock, the pointer coming in at once', () => {
    const env = openSignedIn();
    env.at(250);
    env.presence.sign('move');
    env.at(540);
    assert.deepEqual(env.asked(), ticks(20, 540), 'kept going until 5 minutes after the move');
    env.at(560);
    assert.deepEqual(env.asked(), [], 'stopped at 560 s');
    assert.equal(env.presence.pending(), false);
    // A key at 601 s: the next tick on the 20-second grid of the last check (540 s), at 620 s.
    env.at(601);
    env.presence.sign('key');
    assert.deepEqual(env.asked(), []);
    env.at(620);
    assert.deepEqual(env.asked(), ['tick@620']);
    env.at(950);
    env.asked();
    assert.equal(env.presence.pending(), false);
    env.presence.sign('enter');
    assert.deepEqual(env.asked(), ['sign@950']);
    assert.equal(env.presence.pending(), true);
  });

  test('a page that reloads itself is not a person: it sends nothing and keeps nothing going', () => {
    const env = openSignedIn();
    for (let s = 60; s <= 30 * 60; s += 60) {
      env.at(s);
      env.presence.sign('page');
    }
    // Only the first 5 minutes' heartbeat, from the panel opening; nothing at any page load.
    assert.deepEqual(env.asked(), ticks(20, 280));
    assert.equal(env.timers.size, 0);
  });

  test('another tab keeps it going but sends nothing at that moment; once stopped, it starts again on the heartbeat’s clock', () => {
    const env = openSignedIn();
    env.at(10);
    env.presence.sign('tab');
    assert.deepEqual(env.asked(), [], 'running: nothing of its own');
    env.at(200);
    env.presence.sign('tab');
    env.at(520);
    assert.deepEqual(env.asked(), ticks(20, 480), 'until 5 minutes after the last tab switch');
    assert.equal(env.presence.pending(), false);
    // Switched at 853 s: the last check was at 480 s, so the tick is at 860 s, not at the switch.
    env.at(853);
    env.presence.sign('tab');
    assert.deepEqual(env.asked(), []);
    env.at(860);
    assert.deepEqual(env.asked(), ['tick@860']);
  });

  test('hidden: no timer at all, whatever happens; visible again: a check at once', () => {
    const env = openSignedIn();
    env.at(30);
    env.asked();
    env.visible = false;
    env.presence.visibilityChanged();
    assert.equal(env.timers.size, 0);
    for (const kind of SIGNS) env.presence.sign(kind);
    env.at(150);
    assert.deepEqual(env.asked(), []);
    assert.equal(env.timers.size, 0);
    env.visible = true;
    env.presence.visibilityChanged();
    assert.deepEqual(env.asked(), ['sign@150']);
    env.at(170);
    assert.deepEqual(env.asked(), ['tick@170']);
  });

  test('hidden without being told (the tick finds it hidden): it stops', () => {
    const env = openSignedIn();
    env.visible = false;
    env.advance(HEARTBEAT_MS);
    assert.deepEqual(env.asked(), []);
    assert.equal(env.timers.size, 0);
  });

  test('signed out while it runs: the timer goes and nothing more is sent; signed in again: it runs again', () => {
    const env = openSignedIn();
    env.at(20);
    env.asked();
    env.presence.setSignedIn(false);
    assert.equal(env.timers.size, 0);
    env.at(100);
    env.presence.sign('enter');
    env.at(320);
    assert.deepEqual(env.asked(), []);
    env.presence.setSignedIn(true);
    assert.deepEqual(env.asked(), [], 'signed in just now: the account was just read');
    env.at(340);
    assert.deepEqual(env.asked(), ['tick@340']);
  });

  test('a time to wait in the answer (rate limited, sign-in paused): nothing is asked before it, by tick or by sign; then the heartbeat goes on', async () => {
    let limited = true;
    const env = openSignedIn({ reply: (e) => (limited ? { sent: true, ok: false, kind: 'rate_limited', retryAt: e.t + 90000 } : { sent: true, ok: true }) });
    env.at(20);
    assert.deepEqual(env.asked(), ['tick@20']);
    await flush();
    limited = false;
    env.at(80);
    env.presence.sign('enter');
    env.presence.sign('focus');
    env.at(109);
    assert.deepEqual(env.asked(), [], 'nothing before 110 s');
    env.at(110);
    assert.deepEqual(env.asked(), ['tick@110']);
    env.at(130);
    assert.deepEqual(env.asked(), ['tick@130']);
  });

  test('a check that fails or never answers does not stop the heartbeat', () => {
    let n = 0;
    const env = openSignedIn({
      reply: () => {
        n++;
        if (n === 1) throw new Error('no receiver');
        if (n === 2) return Promise.reject(new Error('closed'));
        return new Promise(() => {});
      },
    });
    env.at(60);
    assert.deepEqual(env.asked(), ['tick@20', 'tick@40', 'tick@60']);
  });

  test('offline: the ticks are skipped and signs send nothing; online again, the next tick asks', () => {
    const env = openSignedIn();
    env.online = false;
    env.at(60);
    env.presence.sign('enter');
    assert.deepEqual(env.asked(), []);
    assert.equal(env.timers.size, 1, 'still on its clock');
    env.online = true;
    env.at(80);
    assert.deepEqual(env.asked(), ['tick@80']);
  });

  test('the fixed timings', () => {
    assert.deepEqual([HEARTBEAT_MS, IDLE_MS, CHECK_FLOOR_MS], [20000, 300000, 5000]);
  });
});
