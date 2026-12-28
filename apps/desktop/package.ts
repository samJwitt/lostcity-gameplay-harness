/**
 * Make an app of its own that needs no Node and can start at login:
 * `pnpm package [--sign "<identity>"] [--notarize "<keychain profile>"]`. It goes to release/.
 *
 * Without an identity the app is only signed for this computer ("ad hoc"). To give it to others,
 * sign it with a "Developer ID Application" certificate and have Apple notarize it. Everybody who
 * has the app can then read the name in that certificate.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { packager } from '@electron/packager';

const { values } = parseArgs({
  options: { sign: { type: 'string' }, notarize: { type: 'string' }, out: { type: 'string' } },
});
if (values.notarize && !values.sign) throw new Error('Only a signed app can be notarized.');

/** All that Chromium needs. By default it could also ask for the camera, the microphone and more. */
const entitlements = ['com.apple.security.cs.allow-jit'];

const here = import.meta.dirname;
const { name, version, devDependencies } = JSON.parse(
  await readFile(path.join(here, 'package.json'), 'utf8'),
) as { name: string; version: string; devDependencies: Record<string, string> };

const dir = await mkdtemp(path.join(tmpdir(), 'harness-package-'));
try {
  execFileSync(process.execPath, [path.join(here, 'build.ts'), path.join(dir, 'dist')], {
    stdio: 'inherit',
  });
  // The name stays as it is, because the saved passwords are encrypted with a key of that name.
  const about = { name, version, type: 'module', main: 'dist/main.js' };
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(about));

  const [folder] = await packager({
    dir,
    name: 'Qwen Game Harness',
    out: path.resolve(values.out ?? path.join(here, '../../release')),
    overwrite: true,
    electronVersion: devDependencies['electron']!,
    appBundleId: 'local.qwen-game-harness',
    appCategoryType: 'public.app-category.games',
    prune: false,
    extendInfo: {
      NSLocalNetworkUsageDescription: 'To reach your own game server and model server.',
    },
    ...(process.platform === 'darwin' && {
      osxSign: values.sign
        ? { identity: values.sign, optionsForFile: () => ({ entitlements }) }
        : {
            identity: '-',
            identityValidation: false,
            // Without a certificate, macOS would not let the app load its own frameworks.
            optionsForFile: () => ({ entitlements, hardenedRuntime: false }),
          },
      ...(values.notarize && { osxNotarize: { keychainProfile: values.notarize } }),
    }),
  });
  if (process.platform === 'darwin') {
    const app = path.join(folder!, 'Qwen Game Harness.app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
    console.log(`Signed ${values.sign ? `as ${values.sign}` : 'for this computer only'}.`);
  }
  console.log(folder);
} finally {
  await rm(dir, { recursive: true, force: true });
}
