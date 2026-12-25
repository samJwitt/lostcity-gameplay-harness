import type { Action, ActResult, ClientStatus, Mark, Overlay, Snapshot } from '@harness/protocol';
import { createGame, readStats } from './game.ts';
import { drawMarks, drawOverlay } from './view.ts';
import { missingFields, type ClientParts } from './client-access.ts';

const IF_BUTTON = 231; // MiniMenuAction.IF_BUTTON
const CC_LOGOUT = 205; // ClientCode.CC_LOGOUT
/** The hosted client's own idle limit, kept while the owner is playing. */
const OWNER_IDLE_MS = 10 * 60_000;
/** The most that the arrow keys allow. */
const STEEPEST = 383;
const SAMPLES = 6;
/** Downloads count as finished after this many seconds without a progress message. */
const QUIET_SECONDS = 3;

/** The parts of the page that the harness uses. */
export interface PageParts {
  now(): number;
  sleep(ms: number): Promise<void>;
  every(ms: number, run: () => void): void;
  /** Runs once before the next frame that is shown. */
  onFrame(run: () => void): void;
  /** Runs for each real mouse or key event; returning true blocks it. */
  onOwnerInput(handler: () => boolean): void;
  /** Cover or uncover the game. */
  setShield(on: boolean): void;
}

/** Reads state and performs actions. Makes no decisions. */
export function createHarness(parts: ClientParts, page: PageParts) {
  const { client, Client, IfType, canvas } = parts;
  const missing = missingFields(parts);
  const samples: { at: number; loop: number; draw: number }[] = [];
  let ownerControl = false;
  let lastOwnerInput = 0;
  let quietSeconds = 0;
  let loginBusy = false;
  let loginError: string | null = null;
  let overlay: Overlay | null = null;

  const game = createGame(parts, page, () => !ownerControl);

  page.setShield(true);
  page.onOwnerInput(() => {
    lastOwnerInput = page.now();
    return !ownerControl;
  });

  page.every(1000, () => {
    const now = page.now();
    samples.push({ at: now, loop: Client.loopCycle, draw: Client.drawCycle });
    if (samples.length > SAMPLES) samples.shift();
    // The client would report the player as idle after 90 seconds without input.
    if (!ownerControl || now - lastOwnerInput < OWNER_IDLE_MS) client.idleTimer = now;
    if (Client.loopCycle > 0 && quietSeconds < QUIET_SECONDS) {
      quietSeconds = client.onDemand?.message ? 0 : quietSeconds + 1;
    }
    // Only for the picture: actions do not depend on where the camera looks.
    if (!ownerControl) client.orbitCameraPitch = STEEPEST;
    client.midiActive = false;
    client.waveEnabled = false;
  });

  page.every(20, () => {
    if (missing.length === 0 && client.ingame) game.poll();
  });

  /** Follows the camera for as long as there is something to show. */
  function showOverlay(): void {
    const pen = parts.overlay.getContext('2d')!;
    if (!overlay) return pen.clearRect(0, 0, parts.overlay.width, parts.overlay.height);
    drawOverlay(pen, client, overlay);
    page.onFrame(showOverlay);
  }

  function rate(of: 'loop' | 'draw'): number | null {
    const first = samples[0];
    const last = samples.at(-1);
    if (!first || !last || last.at <= first.at) return null;
    return Math.round(((last[of] - first[of]) * 10_000) / (last.at - first.at)) / 10;
  }

  function fault(): string | null {
    if (missing.length > 0) {
      return `This game client does not match the harness. Missing: ${missing.join(', ')}`;
    }
    if (client.errorLoading) return `The game could not load: ${client.errorMessage ?? 'unknown'}`;
    if (client.errorStarted || client.errorHost) return 'The game client refused to start.';
    return null;
  }

  return {
    status(): ClientStatus {
      return {
        ready: Client.loopCycle > 0,
        fault: fault(),
        downloading:
          quietSeconds < QUIET_SECONDS ? client.onDemand?.message || 'Checking game files' : null,
        loopCycle: Client.loopCycle,
        loopHz: rate('loop'),
        drawHz: rate('draw'),
        ingame: client.ingame,
        sceneReady: client.ingame && client.sceneState === 2,
        loginBusy,
        // The client empties loginUser when it gives up; login() below does so when it fails.
        reconnecting: !client.ingame && !loginBusy && !ownerControl && client.loginUser !== '',
        loginMessage: loginError ?? `${client.loginMes1} ${client.loginMes2}`.trim(),
        stats:
          client.ingame && client.localPlayer
            ? { combatLevel: client.localPlayer.combatLevel, skills: readStats(parts) }
            : null,
      };
    },

    login(name: string, password: string): void {
      if (loginBusy || client.ingame || Client.loopCycle === 0) return;
      loginBusy = true;
      loginError = null;
      // The client's own reconnect reads these fields.
      client.loginUser = name;
      client.loginPass = password;
      client
        .login(name, password, false)
        .catch((error: unknown) => {
          loginError = `Login failed: ${error instanceof Error ? error.message : 'connection error'}`;
        })
        .finally(() => {
          loginBusy = false;
          if (!client.ingame) {
            client.loginUser = '';
            client.loginPass = '';
          }
        });
    },

    logout(): void {
      if (!client.ingame) return;
      const button = IfType.list.find((c) => c?.clientCode === CC_LOGOUT);
      if (!button) throw new Error('The logout button was not found.');
      client.menuAction[0] = IF_BUTTON;
      client.menuParamA[0] = 0;
      client.menuParamB[0] = 0;
      client.menuParamC[0] = button.id;
      void client.doAction(0);
    },

    setOwnerControl(on: boolean): void {
      ownerControl = on;
      lastOwnerInput = page.now();
      page.setShield(!on);
      if (on) canvas.focus();
      else {
        canvas.blur();
        if (!client.ingame && !loginBusy) {
          // Forget a name the owner typed on the login screen but did not use.
          client.loginUser = '';
          client.loginPass = '';
        }
      }
    },

    /** Null while the world is not loaded. */
    snapshot: (): Promise<Snapshot | null> => game.snapshot(),

    act: (action: Action): Promise<ActResult> => game.act(action),

    screenshot(): string {
      return canvas.toDataURL('image/webp', 0.9);
    },

    picture(marks: Mark[]): string {
      const copy = canvas.ownerDocument.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const pen = copy.getContext('2d')!;
      pen.drawImage(canvas, 0, 0);
      drawMarks(pen, client, marks);
      return copy.toDataURL('image/png');
    },

    /** Null takes it away. */
    setOverlay(show: Overlay | null): void {
      const isNew = overlay === null && show !== null;
      overlay = show;
      if (isNew) page.onFrame(showOverlay);
    },
  };
}

export type PageHarness = ReturnType<typeof createHarness>;
