/* eslint-disable @typescript-eslint/no-explicit-any -- the client's fields are private */
// Entry point of the harness's own build of the game client. Bundled with the client's
// tsconfig, so "#/" means vendor/webclient/src. Not type checked with the rest.
import { Client } from '#/client/Client.js';
import IfType from '#/config/IfType.js';
import { canvas } from '#/graphics/Canvas.js';
import { createHarness } from '../src/harness.ts';

const { nodeId, members } = document.body.dataset;
// High-memory mode, so nothing is left out of the loaded area.
const client = new (Client as any)(Number(nodeId), false, members === 'true');

const inputs = [
  ...['mousedown', 'mouseup', 'mousemove', 'pointerdown', 'pointerup', 'pointermove', 'wheel'],
  ...['touchstart', 'touchend', 'touchmove', 'keydown', 'keyup'],
];

(globalThis as any).harness = createHarness(
  { client, Client: Client as any, IfType: IfType as any, canvas },
  {
    now: () => performance.now(),
    every: (ms, run) => void setInterval(run, ms),
    onOwnerInput(handler) {
      for (const type of inputs) {
        window.addEventListener(
          type,
          (event) => {
            if (event.isTrusted && handler()) {
              event.stopImmediatePropagation();
              event.preventDefault();
            }
          },
          { capture: true, passive: false },
        );
      }
    },
    setShield(on) {
      document.getElementById('shield')!.hidden = !on;
    },
  },
);
