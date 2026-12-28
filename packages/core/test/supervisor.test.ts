import { describe, expect, it, vi } from 'vitest';
import type { ClientStatus, GameBridge } from '@harness/protocol';
import { Supervisor } from '../src/index.ts';

function setup(
  account: { name: string; password: string } | null = { name: 'bot', password: 'pw' },
) {
  let now = 1_000_000;
  const page: ClientStatus = {
    ready: true,
    fault: null,
    downloading: null,
    loopCycle: 1,
    loopHz: 50,
    drawHz: 50,
    ingame: false,
    sceneReady: false,
    loginBusy: false,
    reconnecting: false,
    loginMessage: '',
    stats: null,
  };
  const world = { running: true, answer: '' }; // '' = accept the login
  const bridge = {
    status: vi.fn(async () => {
      if (world.running) page.loopCycle += 50;
      return { ...page };
    }),
    login: vi.fn(async () => {
      if (world.answer) page.loginMessage = world.answer;
      else page.ingame = true;
    }),
    logout: vi.fn(async () => void (page.ingame = false)),
    setOwnerControl: vi.fn(async () => {}),
    snapshot: vi.fn(async () => null),
    act: vi.fn(async () => ({ ok: true as const })),
    screenshot: vi.fn(async () => new Uint8Array()),
    picture: vi.fn(async () => null),
    reload: vi.fn(async () => {
      world.running = true;
      page.ingame = false;
    }),
  } satisfies GameBridge;
  const onRefused = vi.fn(async () => false);
  const current = { account };
  const place = { safe: true };
  const s = new Supervisor({
    ...{ bridge, account: () => current.account, onRefused, now: () => now },
    isSafe: () => place.safe,
  });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      await s.tick();
    }
  };
  return {
    s,
    bridge,
    page,
    world,
    run,
    onRefused,
    current,
    place,
    skip: (ms: number) => (now += ms),
  };
}

describe('Supervisor without its password', () => {
  it('says so, does nothing, and goes on when it can be read again', async () => {
    const t = setup();
    const { account } = t.current;
    Object.defineProperty(t.current, 'account', {
      configurable: true,
      get() {
        throw new Error('no key');
      },
    });
    await t.run(5);
    expect(t.s).toMatchObject({ state: 'logged_out', needsOwner: true });
    expect(t.s.detail).toContain('password cannot be read');
    expect(t.bridge.login).not.toHaveBeenCalled();
    Object.defineProperty(t.current, 'account', { value: account });
    await t.run(5);
    expect(t.s).toMatchObject({ state: 'playing', needsOwner: false });
  });
});

describe('Supervisor', () => {
  it('logs in and stays there', async () => {
    const t = setup();
    await t.run(3600);
    expect(t.s).toMatchObject({ state: 'playing', reconnects: 0, needsOwner: false });
    expect(t.bridge.login).toHaveBeenCalledTimes(1);
    expect(t.bridge.login).toHaveBeenCalledWith('bot', 'pw');
  });

  it('waits for the first download before logging in, but not for ever', async () => {
    const t = setup();
    t.page.downloading = 'Loading extra files - 31%';
    await t.run(60);
    expect(t.bridge.login).not.toHaveBeenCalled();
    expect(t.s).toMatchObject({ state: 'starting', detail: 'Loading extra files - 31%' });
    t.page.downloading = null;
    await t.run(2);
    expect(t.s.state).toBe('playing');

    const slow = setup();
    slow.page.downloading = 'Loading extra files - 31%';
    await slow.run(310);
    expect(slow.s.state).toBe('playing');
  });

  it('waits for an account, then logs in', async () => {
    const t = setup(null);
    await t.run(5);
    expect(t.s).toMatchObject({ state: 'logged_out', needsOwner: true });
    t.current.account = { name: 'new', password: 'x' };
    t.s.retry();
    await t.run(3);
    expect(t.s.state).toBe('playing');
  });

  it('logs in again after being logged out by the server', async () => {
    const t = setup();
    await t.run(5);
    t.page.ingame = false;
    await t.run(5);
    expect(t.s).toMatchObject({ state: 'playing', reconnects: 1 });
    expect(t.bridge.login).toHaveBeenCalledTimes(2);
  });

  it("lets the client's own reconnect finish first, though its loop stands still", async () => {
    const t = setup();
    await t.run(5);
    Object.assign(t.page, { ingame: false, reconnecting: true });
    t.world.running = false;
    await t.run(40);
    expect(t.s.state).toBe('recovering');
    expect(t.bridge.login).toHaveBeenCalledTimes(1);
    expect(t.bridge.reload).not.toHaveBeenCalled();
    await t.run(60);
    expect(t.bridge.reload).toHaveBeenCalledTimes(1);
  });

  it('waits a minute when the account is still logged in', async () => {
    const t = setup();
    t.world.answer = 'Your account is already logged in. Try again in 60 secs...';
    await t.run(50);
    expect(t.bridge.login).toHaveBeenCalledTimes(1);
    t.world.answer = '';
    await t.run(15);
    expect(t.s.state).toBe('playing');
  });

  it.each([
    'Invalid username or password.',
    'RuneScape has been updated! Please reload this page.',
    'Your account has been disabled.',
  ])('stops and asks the owner after "%s"', async (answer) => {
    const t = setup();
    t.world.answer = answer;
    await t.run(3600);
    expect(t.bridge.login).toHaveBeenCalledTimes(1);
    expect(t.s).toMatchObject({ state: 'logged_out', needsOwner: true });
  });

  it('tries the next name when a new one is taken', async () => {
    const t = setup();
    t.world.answer = 'Invalid username or password.';
    t.onRefused.mockImplementationOnce(async () => {
      t.current.account = { name: 'second', password: 'pw2' };
      t.world.answer = '';
      return true;
    });
    await t.run(15);
    expect(t.bridge.login).toHaveBeenLastCalledWith('second', 'pw2');
    expect(t.s.state).toBe('playing');
  });

  it('stays under the login limit when the server is down', async () => {
    const t = setup();
    t.world.answer = 'Error connecting to server.';
    await t.run(600);
    expect(t.bridge.login.mock.calls.length).toBeGreaterThan(20);
    expect(t.bridge.login.mock.calls.length).toBeLessThan(45);
    expect(t.s.needsOwner).toBe(false);
  });

  it('reloads a page that stops or crashes, waiting longer each time', async () => {
    const t = setup();
    await t.run(5);
    t.world.running = false;
    await t.run(15);
    expect(t.bridge.reload).toHaveBeenCalledTimes(1);
    expect(t.s.state).toBe('playing');
    t.bridge.status.mockRejectedValue(new Error('gone'));
    t.bridge.reload.mockImplementation(async () => {});
    await t.run(3600);
    expect(t.bridge.reload.mock.calls.length).toBeLessThan(20);
  });

  it('does not take waking from sleep for a stall', async () => {
    const t = setup();
    await t.run(5);
    t.world.running = false;
    t.skip(3_600_000);
    await t.run(1);
    t.world.running = true;
    await t.run(5);
    expect(t.bridge.reload).not.toHaveBeenCalled();
  });

  it('logs out on Stop and stays out until told to run', async () => {
    const t = setup();
    await t.run(5);
    await t.s.setMode('stop');
    await t.run(60);
    expect(t.bridge.logout).toHaveBeenCalledTimes(1);
    expect(t.s).toMatchObject({ state: 'logged_out', reconnects: 0 });
    await t.s.setMode('run');
    await t.run(3);
    expect(t.s.state).toBe('playing');
  });

  it('waits with logging out until the character is somewhere safe, but not for ever', async () => {
    const t = setup();
    await t.run(5);
    t.place.safe = false;
    await t.s.setMode('stop');
    await t.run(60);
    expect(t.s).toMatchObject({ state: 'playing', leaving: true });
    expect(t.bridge.logout).not.toHaveBeenCalled();
    t.place.safe = true;
    await t.run(2);
    expect(t.s).toMatchObject({ state: 'logged_out', leaving: false });

    const lost = setup();
    lost.place.safe = false;
    await lost.run(5);
    await lost.s.setMode('stop');
    await lost.run(250);
    expect(lost.s.state).toBe('logged_out');
  });

  it('logs out where it is when there is no time', async () => {
    const t = setup();
    await t.run(5);
    t.place.safe = false;
    await t.s.setMode('stop', true);
    expect(t.s.leaving).toBe(false);
    expect(t.bridge.logout).toHaveBeenCalledTimes(1);
  });

  it('stays out while there is no use in playing', async () => {
    const t = setup();
    await t.run(5);
    t.s.rest = 'The model is away.';
    await t.run(600);
    expect(t.s).toMatchObject({ state: 'logged_out', detail: 'The model is away.' });
    expect(t.s).toMatchObject({ needsOwner: false, reconnects: 0 });
    t.s.rest = null;
    await t.run(5);
    expect(t.s.state).toBe('playing');
    expect(t.bridge.login).toHaveBeenCalledTimes(2);
  });

  it('loads the page again once a day, after logging out', async () => {
    const t = setup();
    await t.run(5);
    t.place.safe = false;
    await t.run(24 * 3600);
    expect(t.s.leaving).toBe(true);
    expect(t.bridge.reload).not.toHaveBeenCalled();
    t.place.safe = true;
    await t.run(10);
    expect(t.bridge.logout).toHaveBeenCalledTimes(1);
    expect(t.bridge.reload).toHaveBeenCalledTimes(1);
    expect(t.s).toMatchObject({ state: 'playing', leaving: false, reconnects: 0 });
    await t.run(3600);
    expect(t.bridge.reload).toHaveBeenCalledTimes(1);
  });

  it('leaves the login screen alone while the owner is in control', async () => {
    const t = setup();
    await t.run(5);
    await t.s.setMode('owner');
    expect(t.bridge.setOwnerControl).toHaveBeenLastCalledWith(true);
    expect(t.s.state).toBe('owner_control');
    t.page.ingame = false;
    await t.run(120);
    expect(t.bridge.login).toHaveBeenCalledTimes(1);
    await t.s.setMode('pause');
    await t.run(3);
    expect(t.bridge.setOwnerControl).toHaveBeenLastCalledWith(false);
    expect(t.s.state).toBe('paused');
  });
});
