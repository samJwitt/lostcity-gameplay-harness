import { contextBridge, ipcRenderer } from 'electron';
import type { AppCommands, AppState } from '@harness/protocol';

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const api = {
  /** Run a command of AppCommands. Returns an error text, or null. */
  command<K extends keyof AppCommands>(name: K, ...args: Parameters<AppCommands[K]>) {
    return ipcRenderer.invoke('command', name, args) as Promise<string | null>;
  },
  onState(listener: (state: AppState) => void) {
    const handler = (_: unknown, state: AppState) => listener(state);
    ipcRenderer.on('state', handler);
    ipcRenderer.send('ui-ready');
    return () => void ipcRenderer.off('state', handler);
  },
  /** Tell the app where in the window the game belongs; null hides it. */
  placeGame(bounds: Bounds | null) {
    ipcRenderer.send('place-game', bounds);
  },
};

export type HarnessApi = typeof api;

contextBridge.exposeInMainWorld('harness', api);
