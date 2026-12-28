/** Build the game client, the app and its window into dist/, or into the folder given. */
import { copyFile, cp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build, type BuildOptions } from 'esbuild';

const root = new URL('../../', import.meta.url).pathname;
const out = path.resolve(process.argv[2] ?? `${root}apps/desktop/dist`);
const client = `${root}vendor/webclient`;

const pins = JSON.parse(await readFile(`${root}game-version.json`, 'utf8')) as {
  sources: Record<string, string>;
};
const commit = execFileSync('git', ['-C', client, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
if (commit !== pins.sources['LostCityRS/Client-TS']) {
  throw new Error('vendor/webclient is not at the pinned commit. Run: git submodule update --init');
}

// The client's own bundle.ts holds the login key, so read it from there.
const bundle = await readFile(`${client}/bundle.ts`, 'utf8');
const key = (name: string) => {
  const value = new RegExp(`${name} \\?\\? '(\\d+)'`).exec(bundle)?.[1];
  if (!value) throw new Error(`${name} was not found in the client's bundle.ts`);
  return JSON.stringify(value);
};

const shared: BuildOptions = { bundle: true, logLevel: 'warning', sourcemap: true };

await rm(out, { recursive: true, force: true });
await mkdir(`${out}/client`, { recursive: true });
await Promise.all([
  // Not minified: the harness needs the client's property names.
  build({
    ...shared,
    entryPoints: {
      harness: `${root}packages/bridge/page/entry.ts`,
      ondemandworker: `${client}/src/io/OnDemandWorker.ts`,
    },
    outdir: `${out}/client`,
    format: 'esm',
    target: 'esnext',
    tsconfig: `${client}/tsconfig.json`,
    define: {
      'process.env.SECURE_ORIGIN': '"false"',
      // Set by the page's entry point, to the server's own key or else to the client's.
      'process.env.LOGIN_RSAE': 'loginKey.exponent',
      'process.env.LOGIN_RSAN': 'loginKey.modulus',
      'process.env.LOGIN_EXPONENT': key('LOGIN_RSAE'),
      'process.env.LOGIN_MODULUS': key('LOGIN_RSAN'),
      'process.env.BUILD_TIME': JSON.stringify(new Date().toISOString()),
    },
  }),
  build({
    ...shared,
    entryPoints: {
      main: 'src/main/main.ts',
      'knowledge-worker': 'src/main/knowledge-worker.ts',
    },
    absWorkingDir: `${root}apps/desktop`,
    outdir: out,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['electron'],
    // Packages such as yaml are CommonJS inside, and ask for Node's own modules with require.
    banner: {
      js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);",
    },
  }),
  build({
    ...shared,
    entryPoints: { preload: 'src/main/preload.ts' },
    absWorkingDir: `${root}apps/desktop`,
    outdir: out,
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  build({
    ...shared,
    entryPoints: { ui: 'src/ui/main.tsx' },
    absWorkingDir: `${root}apps/desktop`,
    outdir: out,
    format: 'esm',
    jsx: 'automatic',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  cp(`${root}guides`, `${out}/guides`, { recursive: true }),
  copyFile(`${root}apps/desktop/src/ui/index.html`, `${out}/index.html`),
  copyFile(`${root}packages/bridge/page/page.css`, `${out}/client/page.css`),
  copyFile(`${client}/src/3rdparty/tinymidipcm/tinymidipcm.wasm`, `${out}/client/tinymidipcm.wasm`),
]);
