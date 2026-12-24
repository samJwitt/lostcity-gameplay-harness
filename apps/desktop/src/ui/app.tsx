import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { AppState, Mode } from '@harness/protocol';
import type { HarnessApi } from '../main/preload.ts';

declare global {
  interface Window {
    harness: HarnessApi;
  }
}

const { harness } = window;

const RULE =
  'For servers you host yourself. Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked.';

const stateNames: Record<AppState['state'], string> = {
  starting: 'Starting',
  logging_in: 'Logging in',
  playing: 'Playing',
  paused: 'Paused',
  owner_control: 'You are in control',
  recovering: 'Recovering',
  logged_out: 'Logged out',
};

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [tab, setTab] = useState<'now' | 'settings'>('now');
  useEffect(() => harness.onState(setState), []);
  if (!state) return null;

  return (
    <>
      <header>
        <span className={`dot ${state.needsOwner ? 'attention' : state.state}`} />
        <strong>{state.server ? stateNames[state.state] : 'Not connected'}</strong>
        {state.server && <span className="server">{state.server.address}</span>}
        <span className="spacer" />
        <Controls state={state} />
      </header>
      <main>
        <GameArea visible={state.server !== null}>
          {!state.server && !state.fixed.server && <ServerForm intro />}
        </GameArea>
        <aside>
          <nav>
            {(['now', 'settings'] as const).map((t) => (
              <button key={t} aria-current={tab === t} onClick={() => setTab(t)}>
                {t === 'now' ? 'Now' : 'Settings'}
              </button>
            ))}
          </nav>
          {tab === 'now' ? <Now state={state} /> : <SettingsTab state={state} />}
        </aside>
      </main>
    </>
  );
}

function Controls({ state }: { state: AppState }) {
  const buttons: [Mode, string][] = [
    ['run', state.mode === 'owner' ? 'Hand back' : 'Run'],
    ['pause', 'Pause'],
    ['owner', 'Take over'],
    ['stop', 'Stop safely'],
  ];
  return (
    <div className="controls">
      {buttons.map(([mode, label]) => (
        <button
          key={mode}
          aria-pressed={state.mode === mode}
          disabled={!state.server}
          onClick={() => void harness.command('setMode', mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Keeps a hole in the page where the app draws the live game. */
function GameArea({ visible, children }: { visible: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    const place = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      harness.placeGame(visible ? { x, y, width, height } : null);
    };
    const observer = new ResizeObserver(place);
    observer.observe(element);
    place();
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div className="game" ref={box}>
      {children}
    </div>
  );
}

function Now({ state }: { state: AppState }) {
  if (!state.server)
    return (
      <p>
        {state.detail ||
          (state.fixed.server ? 'Connecting to your server.' : 'Connect to your server to begin.')}
      </p>
    );
  const loaded = state.server.checks.every((c) => c.ok);
  const ago = (at: number | null) =>
    at === null ? 'None yet' : `${duration(Date.now() - at)} ago`;
  return (
    <section>
      <p className={state.needsOwner && state.account ? 'notice' : ''}>
        {state.activity ?? state.detail}
      </p>
      {!loaded && (
        <ul className="checks">
          {state.server.checks.map((c) => (
            <li key={c.name} className={c.ok ? 'ok' : ''}>
              <strong>{c.name}</strong> {c.detail}
            </li>
          ))}
        </ul>
      )}
      {loaded && !state.account && !state.modelUrl && !state.fixed.accountName && (
        <ModelForm url="" />
      )}
      {loaded && !state.account && <AccountForm fixed={state.fixed.accountName} />}
      <dl>
        <dt>Account</dt>
        <dd>{state.account?.name ?? 'None yet'}</dd>
        <dt>Logged in for</dt>
        <dd>
          {state.loggedInSince ? duration(Date.now() - state.loggedInSince) : 'Not logged in'}
        </dd>
        <dt>Game speed</dt>
        <dd>
          {state.loopHz ?? '–'} Hz of 50
          {state.lowestLoopHz !== null && `, lowest ${state.lowestLoopHz}`}
        </dd>
        <dt>Reconnects</dt>
        <dd>{state.reconnects}</dd>
        <dt>Last screenshot</dt>
        <dd>{ago(state.lastScreenshot)}</dd>
      </dl>
      <button onClick={() => void harness.command('openScreenshots')}>Open screenshots</button>
    </section>
  );
}

function SettingsTab({ state }: { state: AppState }) {
  return (
    <section>
      {state.fixed.server ? (
        <FromConfig title="Game server" value={state.server?.address ?? 'Not connected'} />
      ) : (
        <ServerForm address={state.server?.address ?? ''} />
      )}
      {state.fixed.modelUrl ? (
        <FromConfig title="Model server" value={state.modelUrl} />
      ) : (
        <ModelForm url={state.modelUrl} />
      )}
      {state.server && (
        <AccountForm name={state.account?.name ?? ''} fixed={state.fixed.accountName} settings />
      )}
      <p className="quiet">
        One screenshot a minute is saved while the account is being played, and kept for 14 days.
      </p>
    </section>
  );
}

function FromConfig({ title, value }: { title: string; value: string }) {
  return (
    <div className="fixed">
      <h2>{title}</h2>
      {value} <span className="quiet">(set in .env)</span>
    </div>
  );
}

function ServerForm({ address = '', intro = false }: { address?: string; intro?: boolean }) {
  return (
    <CommandForm
      title={intro ? 'Connect to your Lost City server' : 'Game server'}
      button="Connect"
      busy="Checking the server"
      run={(form) => harness.command('setServer', form.get('server') as string)}
    >
      <label>
        Server address
        <input
          name="server"
          required
          defaultValue={address}
          placeholder="http://myserver:8888"
          spellCheck={false}
        />
      </label>
      <p className="quiet">{RULE}</p>
    </CommandForm>
  );
}

function ModelForm({ url }: { url: string }) {
  return (
    <CommandForm
      title="Model server"
      button="Save"
      busy="Checking the model"
      run={(form) => harness.command('setModelUrl', form.get('url') as string)}
    >
      <label>
        Address, ending in /v1
        <input
          name="url"
          defaultValue={url}
          placeholder="http://mymodel:8080/v1"
          spellCheck={false}
        />
      </label>
    </CommandForm>
  );
}

function AccountForm({
  name = '',
  fixed,
  settings = false,
}: {
  name?: string;
  /** The name set in .env, if any. */
  fixed: string | null;
  settings?: boolean;
}) {
  return (
    <>
      {!name && (
        <CommandForm
          title="Game account"
          button={fixed ? `Create the account "${fixed}"` : 'Create an account for the AI'}
          busy="Creating"
          run={() => harness.command('createAccount')}
        >
          <p className="quiet">
            {fixed
              ? 'The AI will always play this account. '
              : 'The model picks a name if a model server is set. '}
            The app makes a random password and keeps it encrypted on this Mac.
          </p>
        </CommandForm>
      )}
      <CommandForm
        title={
          name ? 'Game account' : fixed ? 'Or, if it already exists' : 'Or use an account you made'
        }
        button="Save"
        busy="Saving"
        run={(form) =>
          harness.command('setAccount', form.get('name') as string, form.get('password') as string)
        }
      >
        <label>
          Name
          <input
            name="name"
            required
            maxLength={12}
            defaultValue={fixed ?? name}
            readOnly={fixed !== null}
            spellCheck={false}
          />
        </label>
        <label>
          Password
          <input name="password" type="password" required maxLength={20} />
        </label>
      </CommandForm>
      {settings && name && (
        <button onClick={() => void harness.command('copyPassword')}>Copy password</button>
      )}
    </>
  );
}

function CommandForm(props: {
  title: string;
  button: string;
  busy: string;
  run: (form: FormData) => Promise<string | null>;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError(null);
    const failed = await props.run(new FormData(form));
    setBusy(false);
    setError(failed);
    if (!failed) form.querySelector<HTMLInputElement>('[type=password]')?.setAttribute('value', '');
  }
  return (
    <form onSubmit={(event) => void submit(event)}>
      <h2>{props.title}</h2>
      {props.children}
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      <button disabled={busy}>{busy ? props.busy : props.button}</button>
    </form>
  );
}

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.floor(ms / 1000))} s`;
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}
