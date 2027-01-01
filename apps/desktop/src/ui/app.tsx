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
  type ChatMessage,
  type DecisionTrace,
  type Lesson,
  type Limits,
  type Mode,
  type PlayState,
  type ProgressView,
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
  steer: 'Steer',
  progress: 'Progress',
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
          {!state.server && !state.fixed.server && <ServerForm loginKey={null} intro />}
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
          {tab === 'steer' && <Steer play={state.play} />}
          {tab === 'progress' && <Progress />}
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
        <ModelForm state={state} />
      )}
      {loaded && !state.account && (
        <AccountForm fixed={state.fixed.accountName} encrypts={state.encrypts} />
      )}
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
  return play.doing ?? (play.objective ? 'Qwen is thinking' : 'Qwen is making a plan');
}

function Play({ play }: { play: PlayState }) {
  const [next] = play.queue.filter((g) => g.until === null);
  return (
    <>
      {play.waiting.length > 0 && (
        <div className="waiting">
          <h2>Waiting for you</h2>
          <ul>
            {play.waiting.map((w) => (
              <li key={w.id}>
                <strong>{w.quest}</strong> {w.text}
              </li>
            ))}
          </ul>
          <p className="quiet">
            Take over, do it, then hand back. Whether it is done is checked then. Qwen does other
            things meanwhile.
          </p>
        </div>
      )}
      {play.problem && <p className="notice">{play.problem}</p>}
      {play.doing && play.share !== null && <progress value={play.share} />}
      {play.objective && (
        <dl>
          <dt>Goal</dt>
          <dd>{play.objective}</dd>
          {play.steps.length > 0 && (
            <>
              <dt>Plan</dt>
              <dd>
                <ol className="steps">
                  {play.steps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </dd>
            </>
          )}
          {next && (
            <>
              <dt>After that</dt>
              <dd>{next.text}</dd>
            </>
          )}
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
              <dd>{p.goal > 1 ? `${p.now} of ${p.goal}` : p.now ? 'Done' : 'Not done yet'}</dd>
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
    </>
  );
}

/** Load something now and then again every so often. Null until it is there. */
function usePolled<T>(load: () => Promise<T>, everyMs: number, change = 0): T | null {
  const [value, setValue] = useState<T | null>(null);
  const latest = useRef(load);
  useEffect(() => {
    const look = () => void latest.current().then(setValue, () => {});
    look();
    const timer = setInterval(look, everyMs);
    return () => clearInterval(timer);
  }, [everyMs, change]);
  return value;
}

type Wish = 'tell' | 'addGoal' | 'doNow';

/** Talk to Qwen, and decide what comes when. */
function Steer({ play }: { play: PlayState | null }) {
  const [sent, setSent] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const messages = usePolled<ChatMessage[]>(() => harness.query('messages'), 2000, sent);
  const lessons = usePolled<Lesson[]>(() => harness.query('lessons'), 5000, sent);
  if (!play)
    return <p>Once you are connected to your server, you can tell Qwen what to do here.</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { submitter } = event.nativeEvent as SubmitEvent;
    const wish = ((submitter as HTMLButtonElement | null)?.value ?? 'tell') as Wish;
    const failed = await harness.command(wish, new FormData(form).get('text') as string);
    setError(failed);
    if (failed) return;
    form.reset();
    setSent((n) => n + 1);
  }
  const forget = (what: 'deleteMessage' | 'deleteLesson', id: number) =>
    void harness.command(what, id).then(() => setSent((n) => n + 1));
  return (
    <section>
      <form className="wish" onSubmit={(event) => void submit(event)}>
        <label>
          Tell Qwen something, or give it a goal
          <textarea
            name="text"
            required
            maxLength={300}
            rows={3}
            placeholder="get 15 Mining and 15 Woodcutting"
          />
        </label>
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        <div className="controls">
          <button name="wish" value="tell">
            Tell
          </button>
          <button name="wish" value="addGoal">
            Add as a goal
          </button>
          <button name="wish" value="doNow">
            Do it now
          </button>
        </div>
      </form>

      <h2>Goals</h2>
      <ol className="queue">
        {play.objective && (
          <li className="current">
            <span className="text">{play.objective}</span>
            <span className="quiet">Going on now</span>
            <span className="controls">
              <button onClick={() => void harness.command('setGoal', '')}>Give up</button>
            </span>
          </li>
        )}
        {play.queue.map((goal, i) => (
          <li key={goal.id}>
            <span className="text">{goal.text}</span>
            <span className="quiet">
              {goal.source === 'owner' ? 'Yours.' : `Qwen's: ${goal.why}`}
              {goal.minutes !== null && ` About ${duration(goal.minutes * 60_000)}.`}
              {goal.until !== null &&
                goal.until > Date.now() &&
                ` Rests for ${duration(goal.until - Date.now())}, because it led nowhere.`}
            </span>
            <span className="controls">
              <button
                aria-label={`Move up: ${goal.text}`}
                disabled={i === 0 && goal.source === 'owner'}
                onClick={() => void harness.command('moveGoal', goal.id, 'up')}
              >
                ↑
              </button>
              <button
                aria-label={`Move down: ${goal.text}`}
                disabled={play.queue[i + 1]?.source !== goal.source}
                onClick={() => void harness.command('moveGoal', goal.id, 'down')}
              >
                ↓
              </button>
              <button
                aria-label={`Delete: ${goal.text}`}
                onClick={() => void harness.command('deleteGoal', goal.id)}
              >
                Delete
              </button>
            </span>
          </li>
        ))}
      </ol>
      {!play.objective && play.queue.length === 0 && <p>Qwen is about to make a plan.</p>}
      <p className="quiet">
        Your goals come before those of Qwen. A goal of Qwen's that you move to the top becomes
        yours.
      </p>

      {messages && messages.length > 0 && (
        <>
          <h2>Messages</h2>
          <ol className="messages">
            {messages.map((m) => (
              <li key={m.id} className={m.from}>
                <span className="quiet">
                  {m.from === 'owner' ? 'You' : 'Qwen'},{' '}
                  {new Date(m.at).toLocaleTimeString([], { timeStyle: 'short' })}
                  {m.over && '. Its goal is over, so Qwen is not reminded of it.'}
                </span>
                {m.text}
                <button
                  aria-label={`Delete message: ${m.text}`}
                  onClick={() => forget('deleteMessage', m.id)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ol>
          <p className="quiet">
            Qwen is reminded of what you say for a day, or until the goal of yours that it was about
            is over.
          </p>
        </>
      )}

      {lessons && lessons.length > 0 && (
        <>
          <h2>What Qwen has noted</h2>
          <p className="quiet">It is reminded of these when they fit. Delete what is wrong.</p>
          <ul className="lessons">
            {lessons.map((lesson) => (
              <li key={lesson.id}>
                <strong>{lesson.about}</strong>
                {lesson.text}
                <button
                  aria-label={`Delete note: ${lesson.text}`}
                  onClick={() => forget('deleteLesson', lesson.id)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const hoursText = (hours: number) =>
  hours < 1
    ? 'Under 1 h'
    : hours < 48
      ? `${Math.round(hours)} h`
      : `${Math.round(hours / 24).toLocaleString()} days`;

/** How far it is to all quests and to level 99 in all skills. */
function Progress() {
  const [changed, setChanged] = useState(0);
  const view = usePolled<ProgressView | null>(() => harness.query('progress'), 5000, changed);
  if (!view) return <p>This shows once the character has been in the game.</p>;
  const { quests, skills, hoursLeft, fixes } = view;
  const done = quests.filter((q) => q.state === 'done');
  const points = done.reduce((n, q) => n + q.points, 0);
  const order = { begun: 0, open: 1, done: 2 };
  const sorted = [...quests].sort(
    (a, b) => order[a.state] - order[b.state] || Number(b.guide) - Number(a.guide),
  );
  const word = (q: ProgressView['quests'][number]) =>
    q.waits
      ? 'Waits for you'
      : q.state === 'done'
        ? 'Done'
        : q.state === 'begun'
          ? 'Begun'
          : q.guide
            ? 'Open'
            : 'No guide yet';
  return (
    <section>
      <dl>
        <dt>Quests</dt>
        <dd>
          {done.length} of {quests.length}, {points} quest points
        </dd>
        <dt>Skills at 99</dt>
        <dd>
          {skills.filter((s) => s.level >= 99).length} of {skills.length}
        </dd>
        <dt>Left in all</dt>
        <dd title="A rough guess from what the last week gave, and from the game's data elsewhere">
          About {hoursText(hoursLeft)} of play
        </dd>
      </dl>
      {fixes.length > 0 && (
        <>
          <h2>Fixes for guides</h2>
          <p className="quiet">
            Qwen worked these out where a guide failed. Correct the guide if they are right.
          </p>
          <ul className="fixes">
            {fixes.map((fix) => (
              <li key={fix.id}>
                <strong>
                  {fix.quest}, step {fix.step}
                </strong>
                <span className="quiet">{fix.guide}</span>
                <ol className="steps">
                  {fix.worked.map((what, i) => (
                    <li key={i}>{what}</li>
                  ))}
                </ol>
                <button
                  onClick={() =>
                    void harness.command('dropFix', fix.id).then(() => setChanged((n) => n + 1))
                  }
                >
                  Seen
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <table>
        <thead>
          <tr>
            <th>Skill</th>
            <th>Level</th>
            <th>XP per hour</th>
            <th>To 99</th>
          </tr>
        </thead>
        <tbody>
          {skills.map((s) => (
            <tr key={s.name}>
              <td className="skill">{s.name}</td>
              <td>{s.level}</td>
              <td>{s.xpPerHour === null ? '–' : s.xpPerHour.toLocaleString()}</td>
              <td>{s.level >= 99 ? 'Done' : s.hours === null ? '–' : hoursText(s.hours)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Quest</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((q) => (
            <tr key={q.name}>
              <td>{q.name}</td>
              <td className={q.waits ? 'notice' : q.state === 'done' ? 'good' : 'quiet'}>
                {word(q)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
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
        <ServerForm address={state.server?.address ?? ''} loginKey={state.loginKey} />
      )}
      {state.fixed.modelUrl ? (
        <FromConfig title="Model server" value={state.modelUrl} />
      ) : (
        <ModelForm state={state} />
      )}
      <ModelNote info={state.modelInfo} />
      {state.server && (
        <AccountForm
          name={state.account?.name ?? ''}
          fixed={state.fixed.accountName}
          encrypts={state.encrypts}
          settings
        />
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={state.overlay}
          onChange={(event) => void harness.command('setOverlay', event.target.checked)}
        />
        Show the way and the target over the game
      </label>
      {state.startAtLogin !== null && <StartAtLogin on={state.startAtLogin} />}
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

function StartAtLogin({ on }: { on: boolean }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(event) =>
            void harness.command('setStartAtLogin', event.target.checked).then(setError)
          }
        />
        Start when I log in to this computer
      </label>
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
    </>
  );
}

function ModelNote({ info }: { info: AppState['modelInfo'] }) {
  if (!info) return null;
  return (
    <p className={info.isTuned ? 'quiet' : 'notice'}>
      Answers with {info.model}.
      {!info.isTuned &&
        ' The app was tuned for Qwen 3.8 Flash-Next on gufo. Others can play too, but may be slower, choose worse or send calls that cannot be used. The Model tab shows how it does.'}
    </p>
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

function ServerForm({
  address = '',
  loginKey,
  intro = false,
}: {
  address?: string;
  loginKey: AppState['loginKey'];
  intro?: boolean;
}) {
  return (
    <CommandForm
      title={intro ? 'Connect to your Lost City server' : 'Game server'}
      button="Connect"
      busy="Checking the server"
      run={(form) =>
        harness.command(
          'setServer',
          form.get('server') as string,
          form.get('modulus') as string,
          form.get('exponent') as string,
        )
      }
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
      <details open={loginKey !== null}>
        <summary>The server has a login key of its own</summary>
        <p className="quiet">
          Few do. It is the public key that belongs to the server's private.pem, as decimal numbers.
        </p>
        <label>
          Modulus
          <input name="modulus" defaultValue={loginKey?.modulus} spellCheck={false} />
        </label>
        <label>
          Exponent
          <input name="exponent" defaultValue={loginKey?.exponent} spellCheck={false} />
        </label>
      </details>
    </CommandForm>
  );
}

function ModelForm({ state }: { state: AppState }) {
  return (
    <CommandForm
      title="Model server"
      button="Save"
      busy="Checking the model"
      run={(form) =>
        harness.command(
          'setModel',
          form.get('url') as string,
          form.get('model') as string,
          form.get('key') as string,
        )
      }
    >
      <label>
        Address, ending in /v1
        <input
          name="url"
          defaultValue={state.modelUrl}
          placeholder="http://mymodel:8080/v1"
          spellCheck={false}
        />
      </label>
      <label>
        Model, if it offers several
        <input
          name="model"
          defaultValue={state.modelName}
          placeholder="The first one it lists"
          spellCheck={false}
        />
      </label>
      <label>
        API key, if it needs one
        <input
          name="key"
          type="password"
          placeholder={state.hasModelKey ? 'Saved' : ''}
          autoComplete="off"
        />
      </label>
    </CommandForm>
  );
}

function AccountForm({
  name = '',
  fixed,
  encrypts,
  settings = false,
}: {
  name?: string;
  /** The name set in .env, if any. */
  fixed: string | null;
  encrypts: boolean;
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
            The app makes a random password and keeps it on this computer
            {encrypts ? ', encrypted.' : '. It cannot be encrypted here.'}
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
