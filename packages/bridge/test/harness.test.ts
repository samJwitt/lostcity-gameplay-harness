import { describe, expect, it, vi } from 'vitest';
import { createHarness, type GameClient } from '../src/index.ts';
import { com, fakeClient } from './fake-client.ts';

function setup(change: Partial<GameClient> = {}) {
  const { client, Client, parts, show } = fakeClient(change);
  client.login = change.login ?? vi.fn(client.login);
  client.doAction = vi.fn();
  show(com(1), com(2458, { clientCode: 205 }));
  let now = 0;
  let everySecond = () => {};

  let input = () => false;
  const setShield = vi.fn();
  const harness = createHarness(parts, {
    sleep: async () => {},
    now: () => now,
    every: (ms, run) => {
      if (ms === 1000) everySecond = run;
    },
    onFrame: () => {},
    onOwnerInput: (handler) => (input = handler),
    setShield,
  });
  const pass = (seconds: number, loops = 50, draws = 50) => {
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      Client.loopCycle += loops;
      Client.drawCycle += draws;
      everySecond();
    }
  };
  return { harness, client, Client, parts, setShield, pass, input: () => input(), now: () => now };
}

describe('page harness', () => {
  it('names every missing client field', () => {
    const { parts } = setup();
    delete (parts.client as Partial<GameClient>).idleTimer;
    const page = {
      now: () => 0,
      sleep: async () => {},
      every: () => {},
      onFrame: () => {},
      onOwnerInput: () => {},
      setShield: () => {},
    };
    expect(createHarness(parts, page).status().fault).toContain('client.idleTimer');
  });

  it('measures the loop and draw rates separately', () => {
    const t = setup();
    expect(t.harness.status().loopHz).toBeNull();
    t.pass(10, 50, 12);
    expect(t.harness.status()).toMatchObject({ loopHz: 50, drawHz: 12 });
  });

  it('reports the first download until it has been quiet for a while, and only once', () => {
    const t = setup({ onDemand: { message: 'Loading extra files - 31%' } });
    t.pass(20);
    expect(t.harness.status().downloading).toBe('Loading extra files - 31%');
    t.client.onDemand!.message = '';
    t.pass(2);
    expect(t.harness.status().downloading).not.toBeNull();
    t.pass(1);
    expect(t.harness.status().downloading).toBeNull();
    t.client.onDemand!.message = 'Loading extra files - 5%';
    t.pass(5);
    expect(t.harness.status().downloading).toBeNull();
  });

  it('keeps the player from going idle while the harness is in charge', () => {
    const t = setup();
    t.pass(3600);
    expect(t.client.idleTimer).toBe(t.now());
  });

  it('looks from high up, but leaves the camera to the owner while they play', () => {
    const t = setup();
    t.pass(1);
    expect(t.client.orbitCameraPitch).toBe(383);
    t.harness.setOwnerControl(true);
    t.client.orbitCameraPitch = 200;
    t.pass(5);
    expect(t.client.orbitCameraPitch).toBe(200);
  });

  it('gives the owner the usual ten minutes', () => {
    const t = setup();
    t.harness.setOwnerControl(true);
    t.pass(700);
    expect(t.now() - t.client.idleTimer).toBeGreaterThan(90_000);
    t.input();
    t.pass(1);
    expect(t.client.idleTimer).toBe(t.now());
  });

  it('blocks real input until the owner takes over', () => {
    const t = setup();
    expect(t.input()).toBe(true);
    expect(t.setShield).toHaveBeenLastCalledWith(true);
    t.harness.setOwnerControl(true);
    expect(t.input()).toBe(false);
    expect(t.setShield).toHaveBeenLastCalledWith(false);
    t.harness.setOwnerControl(false);
    expect(t.input()).toBe(true);
  });

  it('logs in with the fields the client reconnects with', async () => {
    const t = setup();
    t.harness.login('bot', 'secret');
    expect(t.client).toMatchObject({ loginUser: 'bot', loginPass: 'secret' });
    expect(t.harness.status().loginBusy).toBe(true);
    await vi.waitFor(() => expect(t.harness.status().loginBusy).toBe(false));
    expect(t.harness.status()).toMatchObject({
      ingame: true,
      reconnecting: false,
      stats: { combatLevel: 3, skills: { defence: { level: 10, now: 7, xp: 1154 } } },
    });
    t.client.ingame = false; // connection lost: the client retries by itself
    expect(t.harness.status().stats).toBeNull();
    expect(t.harness.status().reconnecting).toBe(true);
  });

  it('is not "reconnecting" after a refused or failed login', async () => {
    const refused = setup({
      login: vi.fn(async () => {}),
      loginMes2: 'Invalid username or password.',
    });
    refused.harness.login('bot', 'wrong');
    await vi.waitFor(() => expect(refused.harness.status().loginBusy).toBe(false));
    expect(refused.harness.status()).toMatchObject({
      reconnecting: false,
      loginMessage: 'Invalid username or password.',
    });
    expect(refused.client.loginPass).toBe('');

    const failed = setup({ login: vi.fn(async () => Promise.reject(new Error('eof'))) });
    failed.harness.login('bot', 'x');
    await vi.waitFor(() => expect(failed.harness.status().loginMessage).toBe('Login failed: eof'));
  });

  it("presses the game's own logout button", () => {
    const t = setup({ ingame: true });
    t.harness.logout();
    expect(t.client.menuAction[0]).toBe(231);
    expect(t.client.menuParamC[0]).toBe(2458);
    expect(t.client.doAction).toHaveBeenCalledWith(0);
  });
});
