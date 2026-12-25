import { session, WebContentsView } from 'electron';
import type {
  Action,
  ActResult,
  ClientStatus,
  GameBridge,
  Mark,
  Overlay,
  Snapshot,
} from '@harness/protocol';

const ANSWER_MS = 5_000;

/** The game page, kept running at full speed whether or not anyone can see it. */
export class GameView implements GameBridge {
  readonly view: WebContentsView;
  readonly #origin: string;

  constructor(origin: string, partition: string, onCrash: () => void) {
    this.#origin = origin;
    const own = session.fromPartition(partition);
    const { host } = new URL(origin);
    // The game page may contact the local proxy and nothing else.
    own.webRequest.onBeforeRequest((details, answer) => {
      const url = new URL(details.url);
      const ours = (url.protocol === 'http:' || url.protocol === 'ws:') && url.host === host;
      const local = url.protocol === 'blob:' || url.protocol === 'data:';
      answer({ cancel: !ours && !local });
    });
    own.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    own.setPermissionCheckHandler(() => false);
    own.on('will-download', (event) => event.preventDefault());

    this.view = new WebContentsView({
      webPreferences: {
        session: own,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.view.setBackgroundColor('#000000');
    const page = this.view.webContents;
    page.setAudioMuted(true);
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.on('will-navigate', (event) => event.preventDefault());
    page.on('render-process-gone', onCrash);
  }

  async load(): Promise<void> {
    await this.view.webContents.loadURL(this.#origin);
  }

  async status(): Promise<ClientStatus> {
    const status = await this.#run<ClientStatus | null>('globalThis.harness?.status() ?? null');
    if (!status) throw new Error('The game page is still loading.');
    return status;
  }

  async login(name: string, password: string): Promise<void> {
    await this.#run(`harness.login(${JSON.stringify(name)}, ${JSON.stringify(password)})`);
  }

  async logout(): Promise<void> {
    await this.#run('harness.logout()');
  }

  async setOwnerControl(on: boolean): Promise<void> {
    await this.#run(`globalThis.harness?.setOwnerControl(${on})`);
    if (on) this.view.webContents.focus();
  }

  snapshot(): Promise<Snapshot | null> {
    return this.#run('harness.snapshot()');
  }

  act(action: Action): Promise<ActResult> {
    return this.#run(`harness.act(${JSON.stringify(action)})`);
  }

  async screenshot(): Promise<Uint8Array> {
    const url = await this.#run<string>('harness.screenshot()');
    return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  }

  picture(marks: Mark[]): Promise<string | null> {
    return this.#run(`harness.picture(${JSON.stringify(marks)})`);
  }

  /** Draw something over the game, or take it away. */
  setOverlay(overlay: Overlay | null): Promise<void> {
    return this.#run(`globalThis.harness?.setOverlay(${JSON.stringify(overlay)})`);
  }

  async reload(): Promise<void> {
    await this.load();
  }

  close(): void {
    this.view.webContents.close();
  }

  /** Run code in the page. A page that hangs or has crashed must not hang the app as well. */
  async #run<T = void>(code: string): Promise<T> {
    const page = this.view.webContents;
    if (page.isDestroyed() || page.isCrashed()) throw new Error('The game page is not running.');
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The game page does not answer.')), ANSWER_MS);
    });
    try {
      return await Promise.race([page.executeJavaScript(code) as Promise<T>, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
