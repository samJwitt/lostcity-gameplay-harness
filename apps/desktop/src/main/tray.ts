import { Menu, nativeImage, Tray } from 'electron';
import { stateNames, type AppState, type Mode } from '@harness/protocol';

/** 'H' in a frame, 16 by 16. One character is one pixel. */
const picture = [
  '................',
  '..############..',
  '.##############.',
  '.##..........##.',
  '.##.##....##.##.',
  '.##.##....##.##.',
  '.##.##....##.##.',
  '.##.########.##.',
  '.##.########.##.',
  '.##.##....##.##.',
  '.##.##....##.##.',
  '.##.##....##.##.',
  '.##..........##.',
  '.##############.',
  '..############..',
  '................',
];

function icon() {
  const image = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const size = picture.length * scale;
    const pixels = Buffer.alloc(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const on = picture[Math.floor(y / scale)]![Math.floor(x / scale)] === '#';
        // macOS only looks at the alpha channel and gives it the colour of the menu bar. Elsewhere
        // it is shown as it is, mostly on a dark panel, so it is white.
        if (on) pixels.fill(255, (y * size + x) * 4, (y * size + x + 1) * 4);
      }
    }
    image.addRepresentation({
      scaleFactor: scale,
      width: size,
      height: size,
      buffer: nativeImage
        .createFromBitmap(pixels, { width: size, height: size, scaleFactor: scale })
        .toPNG(),
    });
  }
  image.setTemplateImage(true);
  return image;
}

export interface TrayActions {
  setMode(mode: Mode): void;
  showWindow(): void;
  quit(): void;
}

const MOST_TEXT = 60;
const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT - 1)}…` : text);

/** The menu bar icon: what goes on, and the same four controls as in the window. */
export class MenuBar {
  readonly #tray = new Tray(icon());
  readonly #do: TrayActions;
  #shown = '';

  constructor(actions: TrayActions) {
    this.#do = actions;
  }

  /** Only builds the menu again when it changes, or it would close under the mouse. */
  show(state: AppState): void {
    const { play } = state;
    const status = state.server ? stateNames[state.state] : 'Not connected';
    const doing =
      state.activity ?? (state.state === 'playing' && play?.doing ? play.doing : state.detail);
    const lines = [state.needsOwner ? 'Needs you' : status, doing, play?.objective ?? ''];
    const shown = JSON.stringify([lines, state.mode, state.server !== null]);
    if (shown === this.#shown) return;
    this.#shown = shown;

    const controls: [Mode, string][] = [
      ['run', state.mode === 'owner' ? 'Hand back' : 'Run'],
      ['pause', 'Pause'],
      ['owner', 'Take over'],
      ['stop', 'Stop safely'],
    ];
    this.#tray.setTitle(state.needsOwner ? '!' : '');
    this.#tray.setToolTip(`Lost City Harness: ${lines[0]}`);
    this.#tray.setContextMenu(
      Menu.buildFromTemplate([
        ...lines.filter(Boolean).map((line) => ({ label: cut(line), enabled: false })),
        { type: 'separator' },
        ...controls.map(([mode, label]) => ({
          label,
          type: 'checkbox' as const,
          checked: state.mode === mode,
          enabled: state.server !== null,
          click: () => {
            // The menu ticks what was clicked by itself, so build it again in any case.
            this.#shown = '';
            this.#do.setMode(mode);
          },
        })),
        { type: 'separator' },
        { label: 'Show the window', click: () => this.#do.showWindow() },
        { label: 'Quit', click: () => this.#do.quit() },
      ]),
    );
  }
}
