import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  stateNames,
  type AppState,
  type DecisionTrace,
  type Limits,
  type Mode,
  type PlayState,
  type TimelineEntry,
} from '@harness/protocol';
import type { HarnessApi } from '../main/preload.ts';

declare global {
  interface Window {
    harness: HarnessApi;
  }
}

const { harness } = window;

const RULE =
  'For servers you host yourself. Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked.';

const tabs = {
  now: 'Now',
  stats: 'Stats',
  timeline: 'Timeline',
  model: 'Model',
  settings: 'Settings',
};
type Tab = keyof typeof tabs;

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [tab, setTab] = useState<Tab>('now');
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
          {state.stats && <Vitals stats={state.stats} />}
          <nav>
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <button key={t} aria-current={tab === t} onClick={() => setTab(t)}>
                {tabs[t]}
              </button>
            ))}
          </nav>
          {tab === 'now' && <Now state={state} />}
          {tab === 'stats' && <Stats stats={state.stats} />}
          {tab === 'timeline' && <Timeline />}
          {tab === 'model' && <Model model={state.model} />}
          {tab === 'settings' && <SettingsTab state={state} />}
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
  const { checks } = state.server;
  const loaded = checks.every((c) => c.ok || c.optional);
  const ago = (at: number | null) =>
    at === null ? 'None yet' : `${duration(Date.now() - at)} ago`;
  return (
    <section>
      <p className={state.needsOwner && state.account ? 'notice' : ''}>
        {state.activity ?? doing(state)}
      </p>
      {loaded && state.account && state.play && <Play play={state.play} />}
      {checks.some((c) => !c.ok) && (
        <ul className="checks">
          {checks.map((c) => (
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

type Stats = NonNullable<AppState['stats']>;

/** Health and prayer, whatever tab is open. */
function Vitals({ stats }: { stats: Stats }) {
  const show = { hitpoints: 'Health', prayer: 'Prayer' };
  return (
    <div className="vitals">
      {Object.entries(show).map(([name, label]) => {
        const skill = stats.skills.find((s) => s.name === name);
        if (!skill) return null;
        const { now, level } = skill;
        return (
          <label key={name} className={now * 2 < level ? `${name} low` : name}>
            {label}{' '}
            <strong>
              {now}/{level}
            </strong>
            <meter min={0} max={level} value={Math.min(now, level)} />
          </label>
        );
      })}
    </div>
  );
}

const short = new Intl.NumberFormat('en', { notation: 'compact' });
/** In the order of the game's own tab, row by row. */
const skillOrder = [
  ...['attack', 'hitpoints', 'mining', 'strength', 'agility', 'smithing', 'defence', 'herblore'],
  ...['fishing', 'ranged', 'thieving', 'cooking', 'prayer', 'crafting', 'firemaking', 'magic'],
  ...['fletching', 'woodcutting', 'runecraft'],
];

function Stats({ stats }: { stats: AppState['stats'] }) {
  if (!stats) return <p>The levels show here while the character is in the game.</p>;
  const place = (name: string) => (skillOrder.indexOf(name) + 99) % 99;
  const skills = [...stats.skills].sort((a, b) => place(a.name) - place(b.name));
  return (
    <section>
      <ul className="stats">
        {skills.map(({ name, now, level, xp, next }) => (
          <li
            key={name}
            title={`${xp.toLocaleString()} xp${next ? `, ${next.xp.toLocaleString()} to the next level` : ''}`}
          >
            <span className="skill quiet">{name}</span>
            <span className="level">
              <strong className={now < level ? 'lowered' : now > level ? 'raised' : ''}>
                {now}/{level}
              </strong>
              <small className="quiet">{next ? short.format(next.xp) : 'Highest'}</small>
            </span>
            <progress value={next?.share ?? 1} aria-label={`${name}, way to the next level`} />
          </li>
        ))}
      </ul>
      <dl>
        <dt>Combat level</dt>
        <dd>{stats.combatLevel}</dd>
        <dt>Total level</dt>
        <dd>{skills.reduce((n, s) => n + s.level, 0)}</dd>
        <dt>Total experience</dt>
        <dd>{skills.reduce((n, s) => n + s.xp, 0).toLocaleString()}</dd>
      </dl>
    </section>
  );
}

function doing({ play, state, detail }: AppState): string {
  if (state !== 'playing' || !play) return detail;
  return play.doing ?? (play.objective ? 'Qwen is thinking' : 'Waiting for a goal');
}

function Play({ play }: { play: PlayState }) {
  return (
    <>
      {play.problem && <p className="notice">{play.problem}</p>}
      {play.doing && play.share !== null && <progress value={play.share} />}
      {play.objective && (
        <dl>
          <dt>Goal</dt>
          <dd>{play.objective}</dd>
          {play.resting && (
            <>
              <dt>Resting</dt>
              <dd>
                {play.resting.text}, until{' '}
                {new Date(play.resting.until).toLocaleString([], {
                  weekday: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </dd>
            </>
          )}
          {play.parts.map((p) => (
            <Fragment key={p.label}>
              <dt className="skill">{p.label}</dt>
              <dd>
                {p.now} of {p.goal}
              </dd>
            </Fragment>
          ))}
          {play.why && (
            <>
              <dt>Why</dt>
              <dd>{play.why}</dd>
            </>
          )}
          {play.next && (
            <>
              <dt>Next</dt>
              <dd>{play.next}</dd>
            </>
          )}
          {play.quietMs !== null && (
            <>
              <dt>Last progress</dt>
              <dd>{play.quietMs < 1000 ? 'Just now' : `${duration(play.quietMs)} ago`}</dd>
            </>
          )}
          {play.idleShare !== null && (
            <>
              <dt>Idle</dt>
              <dd>{Math.round(play.idleShare * 100)}% of the time</dd>
            </>
          )}
        </dl>
      )}
      {play.questions.map(({ id, text }) => (
        <CommandForm
          key={id}
          title={`Qwen asks: ${text}`}
          button="Answer"
          busy="Sending"
          run={(form) => harness.command('answer', id, form.get('answer') as string)}
        >
          <label>
            Your answer
            <input name="answer" required maxLength={300} />
          </label>
          <p className="quiet">Qwen plays on meanwhile, and reads this before its next choice.</p>
        </CommandForm>
      ))}
      <CommandForm
        title={play.objective ? 'Change the goal' : 'Give Qwen a goal'}
        button="Set goal"
        busy="Setting"
        run={(form) => harness.command('setGoal', form.get('goal') as string)}
      >
        <label>
          Goal
          <input
            name="goal"
            required
            maxLength={300}
            placeholder="get 15 Mining and 15 Woodcutting"
          />
        </label>
      </CommandForm>
      {play.objective && (
        <button onClick={() => void harness.command('setGoal', '')}>Remove the goal</button>
      )}
    </>
  );
}

function Model({ model }: { model: AppState['model'] }) {
  if (!model) return <p>How fast the model answers shows here once it has been asked something.</p>;
  const seconds = (ms: number | null) => (ms === null ? '–' : `${(ms / 1000).toFixed(1)} s`);
  const { requests, errors, lastError } = model;
  return (
    <section>
      <dl>
        <dt>Usual delay</dt>
        <dd>{seconds(model.delayMs)}</dd>
        <dt>Slowest 5%</dt>
        <dd>over {seconds(model.slowMs)}</dd>
        <dt>Writing speed</dt>
        <dd>
          {model.tokensPerSecond === null ? '–' : `${Math.round(model.tokensPerSecond)} tokens/s`}
        </dd>
        <dt>Read from cache</dt>
        <dd>{model.cacheRate === null ? '–' : `${Math.round(model.cacheRate * 100)}%`}</dd>
        <dt>Questions</dt>
        <dd>{requests.toLocaleString()} since the app started</dd>
        <dt>Errors</dt>
        <dd>{errors === 0 ? 'None' : `${errors} (${((errors / requests) * 100).toFixed(1)}%)`}</dd>
        {lastError && (
          <>
            <dt>Last error</dt>
            <dd>
              {duration(Date.now() - lastError.at)} ago: {lastError.text}
            </dd>
          </>
        )}
      </dl>
      <p className="quiet">Delay, speed and cache are those of the last 300 answers.</p>
    </section>
  );
}

function Timeline() {
  const [entries, setEntries] = useState<TimelineEntry[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const load = () => void harness.query('timeline').then(setEntries, () => {});
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, []);
  if (!entries) return null;
  if (entries.length === 0) return <p>Nothing has been decided yet.</p>;
  return (
    <ol className="timeline">
      {entries.map((e) => (
        <li key={e.id} className={e.kind}>
          <button
            disabled={e.kind !== 'decision'}
            aria-expanded={open === e.id}
            onClick={() => setOpen(open === e.id ? null : e.id)}
          >
            <time>{new Date(e.at).toLocaleTimeString([], { timeStyle: 'short' })}</time>
            <strong>{e.title}</strong>
            {e.status && <span className={`status ${e.status.replace(' ', '-')}`}>{e.status}</span>}
            <span className="text">{e.text}</span>
            {e.result && <span className="quiet">{e.result}</span>}
          </button>
          {open === e.id && <Trace key={e.status} id={e.id} />}
        </li>
      ))}
    </ol>
  );
}

function Trace({ id }: { id: string }) {
  const [trace, setTrace] = useState<DecisionTrace | null>(null);
  useEffect(() => void harness.query('trace', id).then(setTrace, () => {}), [id]);
  if (!trace) return null;
  const gains = Object.entries({ ...trace.items, ...trace.xp });
  return (
    <div className="trace">
      <p className="quiet">
        Qwen took {(trace.modelMs / 1000).toFixed(1)} s{trace.ahead && ', asked ahead'}.{' '}
        {trace.promptTokens} tokens read, {trace.cachedTokens} of them cached;{' '}
        {trace.completionTokens} written.
        {trace.skillMs !== null && ` The skill ran for ${duration(trace.skillMs)}.`}
      </p>
      {gains.length > 0 && (
        <p>{gains.map(([name, n]) => `${n > 0 ? '+' : ''}${n} ${name}`).join(', ')}</p>
      )}
      <h3>What Qwen was told</h3>
      <pre>{trace.input || 'No longer kept'}</pre>
      <h3>What it chose</h3>
      <pre>{trace.call}</pre>
      <h3>What came of it</h3>
      <pre>{trace.result || 'Still going on, or no longer kept'}</pre>
    </div>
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
      <label className="check">
        <input
          type="checkbox"
          checked={state.overlay}
          onChange={(event) => void harness.command('setOverlay', event.target.checked)}
        />
        Show the way and the target over the game
      </label>
      <LimitsForm limits={state.limits} />
    </section>
  );
}

const limitGroups: { title: string; note: string; fields: [keyof Limits, string][] }[] = [
  {
    title: 'Without progress',
    note: 'Qwen is asked for something different, then starts all over, and then the goal rests while it trains something else.',
    fields: [
      ['askAgainMinutes', 'Ask Qwen again after (minutes)'],
      ['startOverMinutes', 'Start all over after (minutes)'],
      ['restAfterMinutes', 'Let the goal rest after (minutes)'],
      ['restHours', 'Try it again after (hours)'],
    ],
  },
  {
    title: 'Keep records',
    note: 'One screenshot a minute is saved while the account is being played. The timeline is kept for ever; its details are not.',
    fields: [
      ['keepTraceDays', 'Details of decisions (days)'],
      ['keepScreenshotDays', 'Screenshots (days)'],
      ['keepRecordingDays', 'Recordings (days)'],
    ],
  },
];

function LimitsForm({ limits }: { limits: Limits }) {
  return limitGroups.map(({ title, note, fields }) => (
    <CommandForm
      key={title}
      title={title}
      button="Save"
      busy="Saving"
      run={(form) => {
        const own = fields.map(([name]) => [name, Number(form.get(name))] as const);
        return harness.command('setLimits', { ...limits, ...Object.fromEntries(own) });
      }}
    >
      <p className="quiet">{note}</p>
      {fields.map(([name, label]) => (
        <label key={name} className="number">
          {label}
          <input
            name={name}
            type="number"
            required
            min={1}
            max={1000}
            defaultValue={limits[name]}
          />
        </label>
      ))}
    </CommandForm>
  ));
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
