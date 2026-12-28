import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

/** Linux has no call for this: desktops start what lies in this folder. */
const entry = () =>
  path.join(
    process.env['XDG_CONFIG_HOME'] ?? path.join(app.getPath('home'), '.config'),
    'autostart/qwen-game-harness.desktop',
  );

/** Only the built app. From the source, macOS would start a bare Electron. */
const isPossible = () => app.isPackaged && ['darwin', 'linux'].includes(process.platform);

/** Whether the app starts when the user logs in. Null if it cannot. */
export function startsAtLogin(): boolean | null {
  if (!isPossible()) return null;
  return process.platform === 'linux'
    ? existsSync(entry())
    : app.getLoginItemSettings().openAtLogin;
}

export function setStartAtLogin(on: boolean): void {
  if (!isPossible()) throw new Error('Only the built app can start at login. See the README.');
  if (process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: on });
    // macOS does not say why, but it lists the app there.
    if (app.getLoginItemSettings().openAtLogin !== on) {
      throw new Error('macOS did not allow it. See System Settings > General > Login Items.');
    }
  } else if (on) {
    mkdirSync(path.dirname(entry()), { recursive: true });
    const command = process.execPath.replace(/(["`$\\])/g, '\\\\$1').replaceAll('%', '%%');
    writeFileSync(
      entry(),
      `[Desktop Entry]\nType=Application\nName=Qwen Game Harness\nExec="${command}"\n`,
    );
  } else rmSync(entry(), { force: true });
}
