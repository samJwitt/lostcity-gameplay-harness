/* eslint-disable @typescript-eslint/no-explicit-any -- the client's fields are private */
// Entry point of the harness's own build of the game client. Bundled with the client's
// tsconfig, so "#/" means vendor/webclient/src. Not type checked with the rest.
import { Client } from '#/client/Client.js';
import { default as Skills } from '#/client/Skills.js';
import IfType from '#/config/IfType.js';
import LocType from '#/config/LocType.js';
import ObjType from '#/config/ObjType.js';
import VarBitType from '#/config/VarBitType.js';
import { canvas } from '#/graphics/Canvas.js';
import { createHarness } from '../src/harness.ts';

const { nodeId, members, loginModulus, loginExponent } = document.body.dataset;
// The build has the client read its key from here, so that a server can have its own.
(globalThis as any).loginKey = {
  modulus: loginModulus ?? process.env.LOGIN_MODULUS,
  exponent: loginExponent ?? process.env.LOGIN_EXPONENT,
};
// High-memory mode, so nothing is left out of the loaded area.
const client = new (Client as any)(Number(nodeId), false, members === 'true');

const inputs = [
  ...['mousedown', 'mouseup', 'mousemove', 'pointerdown', 'pointerup', 'pointermove', 'wheel'],
  ...['touchstart', 'touchend', 'touchmove', 'keydown', 'keyup'],
];

(globalThis as any).harness = createHarness(
  {
    client,
    Client: Client as any,
    IfType: IfType as any,
    LocType,
    ObjType,
    VarBitType,
    skillNames: Skills.names,
    skillUsed: Skills.used,
    canvas,
    overlay: document.getElementById('overlay') as HTMLCanvasElement,
  },
  {
    now: () => performance.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    every: (ms, run) => void setInterval(run, ms),
    onFrame: (run) => void requestAnimationFrame(run),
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
