# Qwen game harness: build plan

A desktop app for macOS and Linux that lets a locally hosted Qwen 3.8 model play a self-hosted Lost City (RuneScape, revision 289) world by itself, for months, without needing window focus.

**It is only for servers people host themselves.** It must never connect to the live game or any other public server. [Section 4.6](#46-choosing-a-server) says how the code enforces this.

This file is written for the coding agent that builds the app in [samJwitt/lostcity-gameplay-harness](https://github.com/samJwitt/lostcity-gameplay-harness). It names the source files it relies on, gives code that has already been run, and says what "done" means for each milestone. **Start with [section 0](#0-repository-and-workflow)**, which also says how far the work is.

The owner's own server address and machine details are in `LOCAL.md`, which stays out of git because the repository is public.

## 0. Repository and workflow

All code is in `https://github.com/samJwitt/lostcity-gameplay-harness`, which is **public**. The license is MIT, chosen by the owner.

**Where things stand** (December 27, 2026)

| Milestone | State |
| --- | --- |
| M0 to M7 | **Complete.** The owner decides when a milestone is complete, and has done so for all eight. What a "Done when" below asked for beyond that is not owed any more: do not list it as open or ask the owner for it again. |
| M8 | **Built,** but the run of 14 days is still to come. See [M8](#m8-finish). Quests go on being played on the owner's server, and what goes wrong there is mended as it is found. All 65 quests have guides, which work in the simulated game; nine have worked on the real server so far. See [M6](#m6-strategist-and-quests). |
| Clue scrolls | **Built**, but not yet tried on a real server. The skill `clue` does easy, medium and hard trails from the scroll to the reward. Only one clue cannot be done, inside a ring of the Duel Arena. The design and what was learned are in [CLUES.md](CLUES.md). |

This plan describes the finished app. Where a part is not built yet, its section says so.

**Starting a session**

1. Read `LOCAL.md`. If it is missing, or an address is not filled in, ask the owner. Never ask for a token or password in chat.
2. Run `git status` and `git pull`. In a new clone, also run `git submodule update --init` and `pnpm install`. Without a global pnpm, use `npx -y pnpm@12.30.1` in its place.
3. Look whether the app is running before you build or start anything. The owner often has it running for hours. Do not stop or restart it, and do not write to `apps/desktop/dist`, which it runs from: build elsewhere with `node build.ts <folder>` in `apps/desktop`. Its records may be read; section 9 says where they are.

**Working**

- **For now, commit and push straight to `main`, without pull requests.** The owner chose this on December 24, 2026, while the project is new.
- Commit in small steps and push regularly, so no work exists only on one machine. Run `pnpm check` before each push.
- When the owner asks for pull requests again: start each change from an up-to-date `main` on a `feature/…` or `fix/…` branch, push it, open the pull request when told to, then switch back to `main`. The owner merges.
- Run type checks, linting, tests and the server address tests in GitHub Actions on every push to `main` and every pull request. CI has no access to the game or model servers.

**Never commit**

- `LOCAL.md`, server addresses other than examples, account names, passwords or keys.
- Databases, logs, decision traces or screenshots from real play.
- `knowledge.sqlite`, or game data copied from the Content repository or downloaded from a server.
- Fixtures that have not been cleaned. The recorder must replace player names, chat text and server addresses before it writes a file.

Check `git status` and the staged diff before each commit.

## 1. Summary

The Hermes attempt failed for two reasons, and this design removes both.

| Problem | Fix |
| --- | --- |
| Qwen misses what it tries to click | Qwen never aims. The harness runs its own build of the web client, reads exact game state from memory, and triggers the same menu actions a click would. Qwen picks a target by ID. |
| Qwen acts once every minute or two | Qwen is not asked for single actions. It picks a goal such as "mine iron until full, then bank", and coded skills carry it out for minutes at a time. Qwen thinks while the character is already working. |

**Stack:** Electron and TypeScript. The game client is TypeScript that draws to a canvas, so it runs unmodified in Chromium, and the harness can import its types directly.

### Decisions already made by the owner

| Topic | Decision |
| --- | --- |
| Control | Structured state and actions by ID. Screenshots only when they help. |
| Autonomy | Qwen plans, coded skills execute. |
| Knowledge | Everything, including quest guides derived from the server's scripts. |
| Finish line | All quests, plus level 99 in every skill. |
| Game server | Configurable, so others can use the app with their own server. **Hard requirement:** it plays on the owner's existing world (address in `LOCAL.md`), unchanged, with an ordinary account at 1x XP. |
| Live game | **Prohibited in code.** Self-hosted servers only, with no override. |
| Running | Live view, unattended 24/7, and the ability to steer or take over. |
| Other players | Ignore everyone. **No trading support.** The owner does any quest step that needs a trade by hand, see [section 12](#12-steps-the-owner-does-by-hand). |
| Model | `unsloth/Qwen3.8-Flash-Next-GGUF`, quant `UD-Q4_K_XL`, on a Framework Desktop, served by gufo as a systemd unit, on a different machine from the harness. |

### What "max everything" means in time

This revision has 68 quests and 19 trainable skills (Slayer is not in the client's list of usable skills). Level 99 is 13,034,431 XP, so all 19 skills need about 248 million XP.

| Average XP per hour | Non-stop days |
| ---: | ---: |
| 20,000 | 516 |
| 30,000 | 344 |
| 50,000 | 206 |

The rates are assumptions, and the harness will replace them with measured ones. The conclusion holds either way: this is a run of many months, so staying alive unattended matters as much as playing well. All quests is a sensible first finish line.

## 2. What the prototype showed

This was tested before the app was built. [Section 13](#13-milestones) has the results since then. A small prototype was run against a temporary copy of the server built from the same pinned commits. The last row was run against the real server, without logging in.

| Claim | Result |
| --- | --- |
| The client can be instrumented without patching it | Works. A small entry file imports `Client` and exposes the instance. |
| It runs with no visible window | Works. In an Electron window that was never shown, the loop ran at 49 Hz (50 is its design rate). |
| Full state can be read from memory | Works. Position, NPCs, objects, interface text and tabs. Scanning the whole loaded area for usable objects took 2.4 ms. |
| Actions work without a mouse or focus | Works. By ID alone, it accepted the character design, talked to the RuneScape Guide, clicked through six dialogue pages and walked to a tile. `document.hasFocus()` was false throughout. |
| The client can be served by the harness while playing on another server | Works, through a small local proxy. |
| The harness client works with the owner's server | It downloaded all game data from there and reached the title screen with no errors. The hosted client also reports revision 289. |

**One trap found:** the client applies interface text over several packets, so reading mid-update gave a page that mixed old and new dialogue lines. Snapshots must wait for the state to settle (section 5.4).

## 3. Architecture

```
┌──────────────────────────── Electron app (Mac) ────────────────────────────┐
│                                                                            │
│  UI view (React)             Game view (Chromium)                          │
│  goal, plan, log, chat       instrumented client + bridge                  │
│        ▲                          ▲  state  │ actions                      │
│        │ IPC                      │         ▼                              │
│  ┌─────┴───────────────── core (plain Node, no Electron) ──────────────┐   │
│  │ strategist ─► operator ─► skill runner ─► reflexes ─► bridge client │   │
│  │ knowledge pack · world router · memory · supervisor                 │   │
│  └──────────┬──────────────────────────────────────┬───────────────────┘   │
│             │                                      │ local proxy           │
└─────────────┼──────────────────────────────────────┼───────────────────────┘
              ▼                                      ▼
     gufo on the Framework Desktop          Lost City server (unchanged)
```

Four layers decide what the character does. Faster layers always win.

**The model decides, the harness supplies facts and acts.** The model chooses the method, when to change it, what to get for it and how to pay. The harness says what is possible, does the arithmetic, plays, keeps the character alive, notices changes and checks results. Its actions are general and work on anything in the knowledge pack, so that no code is written for one fish or one method. The system prompt follows the same rule: it says what the owner wants, how the tools work, what the state means and facts about the game, but no advice on how to play. What the bank holds is listed in full.

| Layer | Runs on | Speed | Job |
| --- | --- | --- | --- |
| Reflexes | Code | Every game tick (0.6 s) | Eat, flee, handle random events, close pop-ups |
| Skills | Code | Every tick, for minutes | Travel, gather, craft, fight, bank, talk |
| Operator | Qwen, a little thinking | About ten seconds, when something needs deciding | Choose the next skill and its settings |
| Strategist | Qwen, thinking | A minute or more, a few times a day | Choose and order objectives, plan how to reach one |

### Repository layout

```
apps/desktop/          Electron main process, preload, UI
packages/core/         agent, skills, reflexes, router, memory, supervisor
packages/bridge/       code that runs inside the game page
packages/protocol/     shared types for snapshots, actions and events
packages/model/        OpenAI-compatible client, gufo specifics
packages/knowledge/    build scripts and query API for the knowledge pack
packages/sim/          a simulated game on the real map, for testing without a server
docker/                start script, window manager and check of the Docker image
vendor/webclient/      Client-TS at a pinned commit (git submodule)
guides/                quest guides, one YAML file each
fixtures/              recorded snapshots and model replies for tests
```

Rules that keep it testable:

- `core` never imports Electron, so it runs from the command line and in tests.
- The bridge contains no decisions. It reads state and performs actions.
- All game access goes through one `GameBridge` interface, with a real and a fake implementation.

Use pnpm workspaces, Vitest, SQLite, Zod for schemas, and React for the UI. Pin the Electron version (the prototype used 45.8.2). esbuild builds everything, the client included, so Bun is not needed.

## 4. The game client

**Only the client program is the harness's own. The world, the account and all game data are the real server's.** The harness cannot use the hosted page (`/rs2.cgi`) as it is, for two reasons:

- The hosted client is a production build: its internal names are scrambled, and the page keeps the running game in a private scope. Nothing outside can read its state or call its actions, which would leave only screenshots and clicks, the approach that already failed.
- Changing the hosted client would mean changing the server.

To the server, the harness's client is an ordinary web client. It is built from the same source and sends the same packets.

### 4.1 Pins

The client must match the server's revision. Use the commits from the server fork's `Dockerfile`:

| Repository | Commit |
| --- | --- |
| LostCityRS/Client-TS | `bd14371aa9cf14050499382cf636a3a7f38a5ad7` |
| LostCityRS/Content | `8b055829b5e3c4356e35a8f50fed11d921595c8a` |
| LostCityRS/Engine-TS | `5ff1ee8e5cdee80c5ddd21a0a28a8b75e214bec4` |

These are the newest commits of the upstream branches for revision 289 as of January 1, 2027, and the server fork's `Dockerfile` has to name the same ones. Follow that file, not upstream: the two can only be brought up to date together, and the app cannot always tell that they differ. What the client downloads, and so the checksums of `/crc1`, were the same before this update and after it, though journals, food and a shop had changed. Keep the commits in one `game-version.json`. When the server moves to a new revision, update that file and rebuild the client and knowledge pack. A mismatch shows up as login response 6; report it in plain words. All three repositories are MIT licensed.

### 4.2 Entry file

No patch to the client is needed. TypeScript's `private` does not exist at run time, and the `dev` build keeps property names (the production build renames them, so never use it here).

The entry file is `packages/bridge/page/entry.ts`. In outline:

```ts
import { Client } from '#/client/Client.js';
import LocType from '#/config/LocType.js';
import NpcType from '#/config/NpcType.js';
import ObjType from '#/config/ObjType.js';
import IfType from '#/config/IfType.js';
import { canvas } from '#/graphics/Canvas.js';

(globalThis as any).H = { LocType, NpcType, ObjType, IfType, canvas };
(globalThis as any).H.c = new (Client as any)(10, 0, true); // node id, low memory, members
```

Use high-memory mode (`0`), even though the owner plays with `?lowmem=1`. Low-memory mode leaves scenery on other floors and some detailed tiles out of the loaded area, so the harness could miss things Qwen needs. It is only a client setting. Turn music and sound off separately.

`apps/desktop/build.ts` bundles it with esbuild, unminified, using the client's own `tsconfig.json`. Nothing is copied into the submodule, so it stays clean. The build stops if the submodule is not at the pinned commit.

Read private fields through one typed file, `packages/bridge/src/client-access.ts`. On start-up it checks that every field it uses exists and stops with a clear message if not.

### 4.3 Local proxy

The client connects to `window.location.host` for both its files and its game socket, so the harness serves it from `http://127.0.0.1:<fixed port>`:

- `/` returns a minimal page with a 765×503 canvas.
- `/client/*` returns the harness build and `tinymidipcm.wasm`. `SCC1_Florestan.sf2` is not in the client's repository, so it is forwarded like other game files.
- Everything else, including the WebSocket upgrade, is forwarded to the game server. The address comes from the server settings and must pass the check in section 4.6.

Bind to loopback only. Keep the port fixed, because the client's cache is stored per origin. If the server sets `web.allowedOrigin`, the proxy must send that value as `Origin`.

### 4.4 Running without focus

- Create the game view with `backgroundThrottling: false`.
- Closing the main window hides it. Only Quit stops the app. On Linux it is minimized instead, because many desktops show no tray icon that could bring it back.
- Hold `powerSaveBlocker.start('prevent-app-suspension')` while running. The display may sleep; the Mac may not. A laptop with its lid closed still sleeps, so tell the user to keep it open or use a desktop Mac.
- Electron's `ready` event comes only after the main file has loaded, so never await `app.whenReady()` at its top level.
- macOS asks once whether the app may use the local network. If refused, every connection to a private address fails with `EHOSTUNREACH`, although the same address works from a terminal. Say so in the error.
- Do not let uncaught errors open Electron's error dialog, which waits for a person. Log them.
- The window can be destroyed instead of hidden. The game must go on without it.
- Never use macOS accessibility, synthetic system events or the real mouse.

### 4.5 Idle logout

The 10-minute idle limit lives in the web client (`patches/webclient/0001-idle-logout-10-minutes.patch` in the server fork), **not** in the server. The harness's own client build would go back to 90 seconds. So the bridge sets `client.idleTimer = performance.now()` once a second while the harness is in charge, and logging out becomes a deliberate choice by the supervisor.

### 4.6 Choosing a server

The server is a setting, with no default. `.env` in the project folder, which git ignores, holds `GAME_SERVER_URL`, `MODEL_BASE_URL` and `ACCOUNT_NAME`; the app fills them in by itself, and they win over anything entered in the app. What is left out is asked for on first run. Accept a pasted game link, such as `http://myserver:8888/rs2.cgi?lowmem=1`, and use only its host and port.

**Settings per server**

| Setting | Source |
| --- | --- |
| Address | Entered by the user |
| Node ID and members flag | Read from the `new Client(id, lowmem, members)` line in the server's `/rs2.cgi` |
| Revision and source commits | 289 at first, from `game-version.json`. Other revisions need their own client build and knowledge pack. |
| Login public key | The client's built-in key, unless the server has one of its own: `LOGIN_RSAN` and `LOGIN_RSAE` in `.env`, or two fields under the address in the app. The build makes the client read it from a global that `entry.ts` sets from the page. |
| Account | Created by the app or entered by the user, stored encrypted per server |

Keep the database, facts and progress separate for each server.

**First-run check:** the address is allowed, the server answers, the client reaches the title screen, and the data checksums from `/crc1` are compared with the knowledge pack. If they differ, warn that the server's content may have been changed and that guides and routes may be wrong. Ask for an account only after this passes. Show the connected server in the top bar.

**Only self-hosted servers.** Two rules, both required:

1. **Allow by address.** The server must be on this computer, a private network or a VPN such as Tailscale. Every public internet address is refused, which covers the live game and all other public servers without having to list them.
2. **Refuse by name.** `runescape.com`, `jagex.com`, `lostcity.rs` and `2004scape.org`, with all their subdomains, are refused even if they appear to resolve to a private address.

This code has been run against 27 allowed and refused addresses, and accepts the owner's server:

```ts
import dns from 'node:dns/promises';
import net from 'node:net';

// Addresses that can only be the user's own machine, home network or VPN.
const allowed = new net.BlockList();
allowed.addSubnet('127.0.0.0', 8, 'ipv4');    // this machine
allowed.addSubnet('10.0.0.0', 8, 'ipv4');     // private networks
allowed.addSubnet('172.16.0.0', 12, 'ipv4');
allowed.addSubnet('192.168.0.0', 16, 'ipv4');
allowed.addSubnet('100.64.0.0', 10, 'ipv4');  // Tailscale and similar
allowed.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local
allowed.addAddress('::1', 'ipv6');
allowed.addSubnet('fc00::', 7, 'ipv6');       // private IPv6
allowed.addSubnet('fe80::', 10, 'ipv6');

// Refused by name whatever they resolve to, subdomains included.
const blockedDomains = ['runescape.com', 'jagex.com', 'lostcity.rs', '2004scape.org'];

export type Target = { hostname: string; port: number; address: string; family: 4 | 6 };
type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

export class ServerNotAllowed extends Error {}

export async function resolveServer(
  input: string,
  lookup: Lookup = h => dns.lookup(h, { all: true })
): Promise<Target> {
  let url: URL;
  try {
    url = new URL(input.includes('://') ? input : `http://${input}`);
  } catch {
    throw new ServerNotAllowed('That is not a valid server address.');
  }
  if (url.protocol !== 'http:') throw new ServerNotAllowed('Use an http:// address.');
  if (url.username || url.password) throw new ServerNotAllowed('Remove the user name and password from the address.');

  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (blockedDomains.some(d => hostname === d || hostname.endsWith(`.${d}`))) {
    throw new ServerNotAllowed('This app only plays on a server you host yourself.');
  }

  const found = net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : await lookup(hostname);
  const own = found.find(a => allowed.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'));
  if (!own) {
    throw new ServerNotAllowed('This app only plays on a server on your own computer, home network or VPN.');
  }
  // Connect to this address, not to the name, so a later DNS change has no effect.
  return { hostname, port: Number(url.port || 80), address: own.address, family: own.family as 4 | 6 };
}
```

Rules for using it:

- The proxy is the only code that connects to a game server. It calls `resolveServer` for every new connection, HTTP and WebSocket, and connects to the returned `address`.
- It never follows redirects.
- The game page may contact the local proxy and nothing else. Enforce this in Electron with `session.webRequest` and a content security policy. The stock client also looks up the last login address through Cloudflare; this blocks that too. The client then falls back to showing the IP address, and the failed lookup is logged as an unhandled rejection, which must not count as a crash.
- **There is no override:** no setting, environment variable, command-line flag or debug build turns the check off. The block list is a constant in the source.
- Tests cover each allowed range and its edges, public IPv4 and IPv6, IPv4 written as a number or inside IPv6, blocked names in mixed case or with a trailing dot, names with both public and private addresses, and a name that changes address after the check.
- Say it in the README, on the first-run screen and next to the address field: "For servers you host yourself. Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked."

Someone who hosts their server on a rented machine can reach it through a VPN or an SSH tunnel to their own computer.

**Limits.** This stops accidental and casual misuse. It cannot stop someone who edits the source, or who tunnels a public server to a private address. As a second barrier, the app speaks only this old revision's protocol, which today's live games do not use. Do not add support for theirs.

## 5. The bridge

### 5.1 Logging in

The client is ready once `Client.loopCycle` is above zero, but it is still downloading "extra files" then. Wait until `onDemand.message` stays empty, for at most 5 minutes, so the world does not load black or incomplete. Then set `loginUser` and `loginPass` on the instance and call `login(user, pass, false)`. Set both fields even though they are also passed as arguments, because the client's own reconnect reads them. Success is `ingame === true` and `sceneState === 2`; otherwise read `loginMes1` and `loginMes2`.

### 5.2 Reading state

| Data | Where in `Client` |
| --- | --- |
| Own position | `mapBuildBaseX + localPlayer.routeX[0]`, same for Z, level is `minusedlevel` |
| NPCs | `npc[npcIds[i]]` for `i < npcCount`; options in `type.op`; sent by the server within about 15 tiles |
| Scenery ("locs") | `world.wallType`, `sceneType`, `gdType`, `decorType` for each of 104×104 tiles; type ID is `(typecode >> 14) & 0x7fff` |
| Ground items | `groundObj[level][x][z]` |
| Inventory, worn, bank, shop | `IfType.list[id].linkObjType` (item ID plus one) and `linkObjNumber` |
| Skills | `statXP`, `statBaseLevel`, `statEffectiveLevel` |
| Open interfaces | `mainModalId`, `chatModalId`, `sideModalId`, `mainOverlayId`, `tutComId`, `sideIcon[]` |
| Interface text and buttons | Walk `IfType.list[id].children`, skip `hide`; `text`, `buttonType`, `buttonText`; evaluate `getIfActive` where the text depends on it |
| Chat and game messages | `chatText`, `chatType`, `chatUsername` |
| Run energy, weight | `runenergy`, `runweight` |
| Hint arrow | `hintType`, `hintNpc`, `hintTileX`, `hintTileZ` |
| Collision | `collision[level].flags` |
| Quest status | Colour of each entry in the `questlist` interface: red, yellow or green |

Some traps:

- `decorType` takes `(level, z, x)`, not `(level, x, z)`.
- Locs with `multiloc` change by variable. Resolve them as `addWorldOptions` does.
- Resolve interface names through `content/pack/interface.pack`. Never hard-code numeric component IDs, which change between revisions.
- **Quest progress is mostly not sent to the client.** Of 159 quest variables, only 11 are transmitted. Read the stage from the quest list colour, the journal text (open it by pressing the quest's entry), inventory and dialogue.

### 5.3 Acting

`Client.doAction(index)` is the client's own menu dispatcher. Put an entry in the menu arrays and call it, and the client does its normal pathfinding and sends its normal packets:

```ts
function act(action: number, a: number, b: number, c: number) {
  const cl = H.c;
  cl.menuAction[0] = action;
  cl.menuParamA[0] = a;
  cl.menuParamB[0] = b;
  cl.menuParamC[0] = c;
  cl.doAction(0);
}
```

| Intent | `action` (from `MiniMenuAction.ts`) | a, b, c |
| --- | --- | --- |
| NPC option 1–5 | 242, 209, 309, 852, 793 | NPC index, 0, 0 |
| Scenery option 1–5 | 625, 721, 743, 357, 1071 | typecode, local x, local z |
| Ground item option 1–5 | 139, 778, 617, 224, 662 | item ID, local x, local z |
| Held item option 1–5 | 694, 962, 795, 681, 100 | item ID, slot, component |
| Interface item button 1–5 | 582, 113, 555, 331, 354 | item ID, slot, component |
| Press a button | 231 | 0, 0, component |
| Continue dialogue | 997 | 0, 0, component |
| Select item to use | 102 | item ID, slot, component |
| Use selected item on NPC, scenery, ground item, held item | 829, 810, 111, 398 | as for that target |
| Select a spell | 274 | 0, 0, component |
| Cast selected spell on NPC, scenery, ground item, held item | 240, 899, 370, 563 | as for that target |
| Close the open window | 737 | 0, 0, 0 |

Walking calls `tryMove(fromX, fromZ, toX, toZ, true, 0, 0, 0, 0, 0, 0)` with local tile coordinates. When `dialogInputOpen` is true ("Enter amount"), push the digits' character codes and then 10 (Enter) into `keyQueue`, advancing `keyQueueWritePos`, as `onkeydown` does.

Dragging an item in the bank (`move`, `packages/bridge/src/drag.ts`) goes through the client's own drag code: the bridge scrolls to the slot, sets what is held (`objDrag…`) and where the mouse lets go of it, and the client finds the slot, moves the item and sends the packet in its next round. That code reads the layout of the window from the client's interface types.

Rules for every action:

1. **Look the target up again** just before acting. If it is gone, return `stale` with the nearest alternatives.
2. **Send at most two interactions per tick.** The server decodes at most five user packets a tick, and one interaction is usually two packets.
3. **Watch for the result** (movement, animation, dialogue, XP, item change, or a message such as "I can't reach that!") and report `ok`, `failed` or `timeout` with the reason.
4. **Offer no way to send public chat or commands.** Reject any text starting with `::`. The AI's account should have `staffmodlevel` 0 as well.
5. **Ask again when the game was not listening.** Many of its scripts give the item first and hold the character for a tick or more after that (`p_delay`). The server drops every click of that time without a word (`player.delayed` in the handlers of the engine). So for five ticks after something was made, used up or learnt, `Player` sends an action again at every tick until it shows that it was heard. Messages do not count for that, nor does an animation that was already running, as they may belong to what went before. On December 29, 2026, without this rule, each bucket of water and each soft clay took 13 or 14 ticks in place of 2 and 3. `pnpm sim pace` makes some of everything and fails when the character stands about between one and the next.

### 5.4 Snapshots and events

- Poll cheaply every 100 ms and emit a snapshot once per game tick.
- A snapshot is settled when the client's incoming packets have paused for 60 ms and interface text is the same in two successive reads. Cap the wait at 600 ms and mark it `unsettled` if reached.
- Emit events for changes: `xp`, `level_up`, `item_gained`, `item_lost`, `hp`, `dialogue_opened`, `interface_opened`, `message`, `npc_targeting_me`, `died`, `quest_started`, `quest_done`, `disconnected`. If more than two quests change at once, the list was only being filled in after the login, and no event is sent.
- Give each entity an ID that lasts while it is visible: `n12` for NPCs, `l7` for scenery, `g3` for ground items, `i5` for inventory slots.

### 5.5 Screenshots

**One a minute.** At the owner's request, the app saves a picture of the game every minute while the account is being played, by Qwen or by the owner, but not while paused. They are WebP files of about 75 KB in `servers/<server>/screenshots/<day>/`, kept for 14 days. They may show other players' names and chat, so they never go into git.

`canvas.toDataURL('image/png')` works while hidden. For vision requests, optionally draw numbered labels on nearby objects, using the client's own projection (`getOverlayPos`). Qwen answers with a label, never with coordinates.

## 6. Skills

A skill is a coded routine that runs for seconds to many minutes and needs no model calls.

```ts
interface Skill<P> {
  name: string;
  params: z.ZodType<P>;
  check(ctx: Ctx, p: P): Problem[];              // missing level, tool, item, coins
  run(ctx: Ctx, p: P): AsyncGenerator<Progress, Result>;
}
type Result = { status: 'done' | 'blocked' | 'interrupted' | 'stuck'; reason: string; gained: Delta };
```

Shared behaviour, written once in the runner:

- Validate parameters and run `check` first, so a bad request fails at once with a useful reason.
- Pause for reflexes, then resume or restart the current step.
- Detect being stuck: no change in position, XP, inventory or interface for 20 seconds. Try the skill's own recovery once, then return `stuck`.
- Record duration, XP, items, coins and food used.

### Skill list

| Skill | Main parameters | Notes |
| --- | --- | --- |
| `travel` | place or coordinates, teleport or not | Uses the world router (section 7) |
| `talk` | NPC, purpose | Clicks through, stops at a choice unless a guide gives the answer |
| `choose` | option number | |
| `interact` | target, option | One-off action on anything visible |
| `use_item` | item, target | |
| `gather` | resource, area, stop condition | Mining, woodcutting, fishing; drop or bank |
| `make` | product, amount | Cooking, smithing, crafting, fletching, herblore, runecraft, firemaking |
| `fight` | NPC, area, style, spell, food, meals, loot, bury, prayers, prayer doses, stop condition | With style magic it casts the spell that is named and fetches its runes; with ranged it takes a bow in the hand. Takes as many meals out of the bank as `meals` says, or a full bag without it, and again when they are eaten up; more than that goes back into the bank if one is near or the bag is full. When the bag is full, it eats what heals in full, and else brings the loot to the bank and comes back; a meal only gives way to what is worth more coins than it. From the second load on it takes no more meals than a load has turned out to take. The bank is the retreat point |
| `cast` | spell, target, amount, level | Alchemy, enchanting, superheating, teleports and curses, over and over. Fetches the runes and items, and walks to whom a curse is cast on |
| `thieve` | target, area, food, drop or bank, stop condition | Pockets, stalls and chests. Waits out being stunned, eats, and steals from a stall only while nobody who minds has it in sight |
| `agility` | course, stop condition | Counts laps. The Wilderness course only if the objective names the Wilderness |
| `pray` | bones, amount, level | Buries them. No altar takes bones in this version of the game |
| `bank` | deposit, withdraw | Goes to the nearest reachable bank. An item with `(noted)` after its name is withdrawn as notes, and notes go by that name everywhere. Keeps the bank in order and throws away what is of no use any more (below) |
| `shop` | shop, buy and sell lists | Fetches coins, and goods as notes, from the bank, sells first, then buys |
| `equip` | items or "best for melee" | |
| `loot` | item list, radius | |
| `quest_step` | quest, food, prayers | Follows the guide of a quest from where the journal says it is, step after step, until something is missing or fails |
| `clue` | food | Follows the trail of the clue scroll in the bag or bank, one clue after another, up to the reward, or says what is missing or cannot be done |
| `train` | skill, target level, method, area, food | Carries out the method that the model chose. Code never picks one |
| `wait` | condition, limit | |

**Built so far:** `travel`, `talk`, `choose`, `interact`, `use_item`, `gather`, `make`, `fight`, `bank`, `shop`, `equip`, `loot`, `wait`, `quest_step`, `cast`, `thieve`, `agility`, `pray`, `train` and `clue`, so all of them. `reclaim` fetches what was lost at a death, when the model asks for it.

`train` and `quest_step` are built from the others. **Build in this order:** `travel`, `talk`, `interact`, `bank`, `gather`, `fight`, `make`, `quest_step`, then the rest.

`gather` works with everything the knowledge pack knows how to mine, cut or catch: the pack reads it from the game's own tables, with the level, the experience and what is needed for it (`Resource`), and finds the places on the map (`World.workplaces`). A place is a group of rocks, trees or fishing spots close together, with how many there are, the nearest bank, who attacks there, and how much of the time they are near enough to (`Attacker.often`), because a rat that passes by is not a mugger that lives there. The only hand-written part left is a few names, such as "Varrock east mine", because the map has none for them. The model is told the best places for what it can gather at the start of a conversation, and again when a level opens something new (`WORK`); `lookup` names more. Without a place, `gather` takes the best one by the way there, the way to the bank, how many there are and danger. With a place, it says once what speaks against it: that there is none, that somewhere else is much better, or that the place is there for something else, such as a mine for trees. It names other places, and works there if it is asked again. `fight` does the same when the creature does not live there. If the character has less than half its hitpoints, `gather` also says once that somebody attacks there. Once it had to run away, it does not go back to where it would only have to run again, which is while it is that weak or after a second time: it works out of reach, or ends and tells the model where it can go on in safety: first the same thing elsewhere, then others of the same skill, then other work nearby. `gather` goes back from the bank to where it worked last. What it needs, such as a pickaxe, or a rod and bait, it takes out of the bank. If that has none, it ends and says which shops sell it, for how much, and how many coins there are. Whether to buy one, which, and what to sell for it is the model's choice. When none is in view, it looks at the other known spots within 30 tiles before it waits or gives up, because fishing spots move.

`make` works with every recipe in the pack (`packages/knowledge/src/recipes.ts`): cooking, smelting, smithing, crafting, fletching, herblore, runecraft and fires. It takes the materials and tools out of the bank, goes to the best range, furnace, anvil or altar, and carries on until the amount or the level is reached or the materials are used up. If a material is missing but could itself be made of what there is, that is made first: pots from clay, over water and soft clay. The state lists what there is material for (`CAN MAKE`).

`gather` also gets what takes no skill, and `make` mills flour: what lies about, what is picked, such as Grain and Flax, and what an animal gives, such as milk and wool (`Find`, section 7.4). It is done with the same means as a step of a quest.

`fight` finds the creature by itself: the pack knows where each kind lives (`World.lairs`), with its hitpoints and hardest hit. The model is told whom it could train on (`FIGHT`), and what there is to eat (`FOOD`) while the goal needs fighting or the character is hurt. If it names a food, that is fetched from the bank before the fight and whenever it is eaten up; without one, the skill ends when the character has to run away. If there is food in the bank and none was named, it says so once. It picks up what the model lists in `loot`, by name or by kind ("runes"), and nothing else, and with `bury` it buries the bones where they fall. Only a quest's fight whose guide lists nothing takes coins, runes, arrows and gems. `FIGHT` names all that each creature leaves, also what comes seldom, with what it is worth and what bones give when buried, and what a kill brings in coins on average, with herbs counted by what they may turn out to be. Besides those that train best, the list has up to three that leave the most for the time, so that the model can weigh drops against experience; which counts for more is its choice. How to weigh them is said in the heading of `FIGHT` and not in the system prompt: `sim decide` moves by up to 16 points when a single sentence of that prompt is only put in other words, so compare several runs, and a harmless rewording, before blaming a change. If the list has something that no creature leaves, or that only has another name, such as "Unidentified herb" for what the game calls "Herb", the skill says so once. On December 28, 2026, it had left fire runes lying: any list took the place of the usual things, and the model was only told of what comes at least once in ten times. A fight ends with how many hitpoints the hits took and what was left lying, so that the model can choose fewer meals and more loot. On December 28, 2026, it took 40 tunas on five trips to the Al-Kharid warriors, needed none of them, dropped 18 and ate 21 only to make room, as a bag counted as full of loot only once no food was left in it. So now a full bag goes to the bank with its food, and `Player.loads` remembers for each creature how many hitpoints food had to make up for and how many slots of loot came with it: that gives the meals for the next load, with a quarter and two meals to spare, and never more than `meals`. On December 27, 2026, it fought unicorns with 27 meals in a full bag and left every horn, because it was told neither. Whoever is killed lies there for some ticks before anything drops, so it waits for that. `GEAR` in the state names better weapons and armour that the character could wear, from the bank or from a shop that it has the coins for, and `fight` says so once.

**Prayers** (`packages/core/src/prayers.ts` and `skills/prayer.ts`). The pack has what each prayer does, in the words of its tab, how fast it uses up the points, and which do not go together (`World.prayers`). The model is told those that its level allows and how long the points last for each (`PRAYERS`, below `FIGHT`), and names the ones that it wants for a fight; `quest_step` has those of its guide on anyway. They are on only while there is somebody to fight. Points come back at an altar, by the owner's wish: with less than 70 % left, a fight with prayers goes by one first, up to 500 steps out of the way with none left and less far with more, but never past somebody strong, into the Wilderness, or where no way on is known. When the points run out in the middle of a job, it goes there and comes back if that is within 160 steps, and else fights on without. Potions are scarce, so they are drunk only in a fight whose points are nearly gone, and only as many doses as the model allowed with `prayer_doses`, in a quest whose guide lists them, or where there is no way out. In a quest's fight, prayers that the model added go off at half the points, which are kept for those that the guide needs.

`shop` knows the shops whose keeper has a "Trade" or "Buy" option, and from a reviewed list those that open in a conversation (`packages/knowledge/src/shops.ts`). It leaves out those that open after a quest until it is done. The two stores of Razmire in Mort'ton are missing. It says what things cost and whether there are coins enough. When a shop does not sell what is wanted, it says where else that is sold before anyone walks there. Asked to sell and buy in one go, it sells nothing if there are coins enough, and says so. It warns once before a purchase leaves less than a ship costs. When told to sell all of something, it stops once the price has fallen to half; with an amount, it goes on. Before it sells what a skill trains on, it says so once, and before each sale to a shop that has too many already, it says what that pays now (section 7.5).

**A tidy bank** (`packages/core/src/skills/tidy.ts`, by the owner's wish). Every skill that opens a bank also puts it in order, after depositing and before withdrawing: coins; runes; arrows and what is thrown; potions; food; weapons and armour for melee, ranged and magic; supplies, with tools first and then by skill; quest items; what clues need, the spade included; clothes; the rest; and last what is of no use. The pack has the place of every item (`World.shelved`, `packages/knowledge/src/shelves.ts`), worked out from the game's own settings. Within each part, things go by tier first and by type second, from the lowest tier up, also by the owner's wish: all bronze arms from the weapon to the legs, then all iron ones, and so on. The tier of arms and of axes and pickaxes is the level for wearing them, and at the same level the one for the bars of their metal, so that bronze comes before iron; within it they go by where they are worn, then by value. What has no such level, such as amulets, comes after all tiers. Ammunition goes the same way, where arrows take the level of other things with the same first word. Supplies go by skill; there, kinds that come in the same tiers are found by their names (arrowtips and dart tips; uncut gems, cut gems and jewellery; herbs and unfinished potions) and go by tier as well, while other kinds (ores, bars, logs, raw fish, as the game's categories and models tell) stay together, by the level for getting or making them. Runes and potions go by such a level too, the fullest potion first; bones by their experience; food by what it heals. Quest items go by quest and name, clothes by where they are worn and what looks alike, and the rest by name. The item's number decides only between those that are alike in all of that. It uses the bank's "Insert" mode and leaves it on, with as few drags as can be, two a tick: a bank with 150 kinds of things in a mess takes about 40 seconds once, and after that each new kind takes one drag.

**Throwing away** what is of no use, also by the owner's wish. Before a skill that needs no window, and on each visit to a bank, the character drops such things from the bag and out of the bank, and the reason at the end of the skill says so. Only two sorts count. The first is good for nothing at all: no script and no table of the game does anything with it but hand it out, and it can only be dropped, such as Rotten food and most burnt food (Burnt meat, which a quest takes, is kept). The second is what a guide lists as `spent`, once the journal shows that quest as done. It is kept as long as the goal still asks for it, or the guide of a quest that is not done names it, and whatever `guardrails.ts` protects stays too. When in doubt, a thing is kept: what opens a door or a chest, is the way back to a place (such as a greegree), can be worn, or has not been looked at is not in the lists.

`quest_step` reads the quest's journal, finds the stage that has this text, and does the first step of the guide that fits the stage and the bag. What a step needs comes out of the bank; what is in neither is the model's to get, and the skill ends by naming it, how it is come by, and the quickest ways to get it and bring it there (section 7.4). With `food`, meals are fetched before a fight and before a step marked `danger`. What a quest needs is never eaten (`Player.kept`). What the quest has no use for goes into the bank first, if a step would find no room, or if it is a lot and a bank is close by. A step that only the owner can do ends the skill with `waits` (section 12).

**Clue scrolls** are solved by a skill of their own, `clue`, from the scroll in the bag or bank up to the reward. What each scroll asks is in the pack (`World.clues`), and each step is done by the same code as a step of a quest (`packages/core/src/skills/step.ts`). It does the clues of all three tiers: what is dug for, searched or asked of somebody, keys that a creature leaves, questions with a number, puzzle boxes, and coordinates, for which it gets the instruments first and fights whoever guards the place. Before the Wilderness or such a fight the model is told once what is at stake and what a trail of that tier brings on average, and decides. Only the one inside a ring of the Duel Arena cannot be done. The design is in [CLUES.md](CLUES.md).

### Reflexes

These run every tick and can interrupt any skill. They are in `packages/core/src/skills/reflexes.ts` and the files beside it. Trade and duel requests need no answer, so nothing is done about them.

| Trigger | Response |
| --- | --- |
| Hitpoints below 50%, or not enough left for two of the hardest hits of all who attack (but never above 80%) | Eat |
| On the way somewhere, an attacker who can be walked past: three of its hardest hits (from the knowledge pack) take less than the hitpoints of the moment | Walk on, without a detour, a fight or running away |
| No food and hitpoints below 40%, or a surprise attacker well above own level | Run, or teleport to a town if hitpoints are below 40%, there is no food, and level and runes allow it |
| Poisoned | Cure if possible, otherwise raise the food threshold to 70% |
| "Continue" box, level-up message or quest scroll with nothing pending | Dismiss |
| Trade or duel request | Ignore |
| Run energy above 60% while travelling | Turn run on |
| Random event | Run its handler |
| Death | Record cause, item losses and place, then run recovery |

**Random events** (`packages/core/src/random-events.ts` and `skills/random-events.ts`; `pnpm knowledge` checks their IDs against the pinned content). The server rolls every 500 ticks (5 minutes): 1 in 24, or 1 in 12 after staying in the same area. Expect one every one to two hours on average, so on a months-long run there will be thousands.

- **Harmless if answered:** genie, drunken dwarf, mysterious old man. Talk to them promptly, also in a fight and in the middle of other work; ignoring the genie teleports the character to a random place. A click while the game holds the character still is lost, so they are asked again until they answer. The genie gives a lamp, which no bank takes. Code rubs it at once, also in the middle of a job (`skills/use-lamp.ts`), for the highest skill that the objective asks for, or else the highest there is, because each level is worth 10 XP.
- **Hostile:** swarm, rock golem, river troll, tree spirit, zombie, shade, watchman. The server picks one that is too strong for the character, so it always runs. Where running away only leads to and fro, such as on a shore, it runs right past to where the map knows a way.
- **Tool and place hazards:** gas from rocks, whirlpool, lost axe head or pickaxe head, poisonous chest. Stop, move away, or recover the part.
- **Puzzles:** strange box (it multiplies in the inventory until solved), mime, maze. The state holds the answer to each, so no screenshot is needed.

**Death.** The three most valuable items are kept, or none if skulled. Everything else drops at the spot. The character reappears in Lumbridge. Recovery compares the value of the lost items (from the game's own prices, and more for a tool that the character has no other of) with the way there and the strength of the killer, and tells the model, together with how long they will still lie there. The model decides whether to go back. Only while the model does not answer does code decide, because the things do not wait (`worth.ts`). The best defence is a rule that skills carry only what they need.

## 7. Knowledge pack

A build script turns the pinned Content repository into one read-only `knowledge.sqlite`. Make it runnable from the app on each user's machine, so the game data itself need not be shipped (see section 15). The app does this by itself at the first start: it gets the `maps`, `pack` and `scripts` folders of the pinned commit from GitHub, builds in a worker thread, which takes about 7 seconds, and keeps only the database (22 MB). The character waits for it, because without it the model knows neither ways nor guides.

| Data | Source in Content |
| --- | --- |
| Names and IDs | `pack/*.pack` |
| Items, NPCs, scenery | `scripts/**/*.obj`, `*.npc`, `*.loc` |
| Where things are | `maps/*.jm2`: 534 map squares with `MAP`, `LOC`, `NPC` and `OBJ` sections |
| Shops | `.inv` stock, plus `owned_shop` and price parameters on NPCs |
| Drops | `scripts/drop tables`, `[ai_queue3,…]` triggers, followed through every branch with its share (`packages/knowledge/src/drops.ts`), so that shared tables such as the gem table count too. Some things are only left above the ground or under it, such as the nature and the chaos talisman |
| Skill requirements and XP | `.dbrow`, `.struct` and `.param` files under `scripts/skill_*` |
| Spells and prayers | `magic_spells.dbrow`, `prayers.dbrow` |
| Quests | `scripts/quests/quest_*`, `scripts/general/scripts/quests.rs2` |

**Check it against the live server.** `GET /crc1` on the server returns checksums of its data files. Compared with a fresh build from the pinned commits, configs, interfaces, textures, media, sounds and the title matched. The version list, which covers models, animations and maps, did not. The maps themselves were compared on December 24, 2026, as the client downloads them: all 534 squares have exactly the walkable tiles and scenery of the Content repository, so the router can rely on it. The difference is elsewhere, or only in the compression.

The expected checksums of the files that matched are in `game-version.json`. The app compares them each time it connects and says on the Now tab which files differ. It plays on, because the difference may not matter.

It is searched by the `lookup` tool with SQLite full-text search. Return short, ranked answers, such as "Iron ore: mined at level 15, 35 XP; nearest rocks 14 tiles north-east".

### 7.1 World router

The client can only path inside the 104×104 tiles it has loaded, so long trips need a global map.

1. Build walkability for every tile from `maps/*.jm2`. Port the logic in the engine's `src/engine/GameMap.ts` and `src/engine/routefinder/`, rather than writing new rules.
2. Add links that are not walking: doors, gates, ladders, stairs, boats, carts, gliders, teleports, agility shortcuts. Extract the regular ones from `ladders+stairs` and `doors`, and keep a reviewed table for the rest. Each link has requirements (level, quest, item, coins) and a cost in ticks.
3. Search all tiles directly. A region graph with A* was planned here, but one search over the whole world takes 3 to 130 ms, so it is not needed.
4. Weight dangerous places by monster level and aggression against the character's own level. Exclude the Wilderness unless a goal needs it.
5. Follow the route in hops of about 20–40 tiles. Replan if blocked, and remember blocked links for a while.

Doors change while playing, so always trust the live collision data over the precomputed map.

Where doors, ladders and trapdoors lead is not written down by hand: a small interpreter runs the game's own `.rs2` scripts just far enough to see it. What only opens after a quest is a link that asks for that quest; what depends on anything else that the client is not told is left closed. A place with a name counts as reached only from inside: where no way in is known, as at Melzar's Maze, the character stops outside, is told so, and the journey test leaves the place out. A place is where the game's own map writes its name, which can be some way off: "Toll Gate" is written 10 tiles inside Al Kharid, so a character without 10 coins walks all the way round to it. Ways behind a conversation are in a reviewed table (`packages/knowledge/src/passages.ts`): the ships of Port Sarim, Karamja, Brimhaven, Ardougne, Entrana, Miscellania and Shilo Village, the carts between Brimhaven and Shilo Village, the gnomes' gliders, the spirit trees, Elkoy's maze, the toll gate to Al Kharid, the Shantay Pass, the gate of the gnomes' stronghold, and the agility shortcuts that the interpreter cannot follow. Links ask for levels, items and quests, and for Entrana that no weapon or armour is carried. When a way is closed, `travel` says what it takes. Before the desert it says once what the heat does. `travel` casts a teleport only when the model asks for it (`teleport: true`), if the runes are in the bag and it saves at least a minute; otherwise it says afterwards what the teleport would have saved. Not covered yet: the stepping stones and the log near Shilo Village, where a slip costs hitpoints.

### 7.2 Quest guides

One YAML file per quest in `guides/`, named by the quest's key in the scripts. The format is in `packages/protocol/src/guides.ts`. They are drafted by a model from the quest's `.rs2` scripts and journal file, then checked by a script and reviewed.

```yaml
id: vampire
name: Vampire Slayer
free: true
minutes: 15
requires: { combat: 30 } # also quests, skills and quest_points
risks: Count Draynor is level 34 …
items:
  - { item: Hammer, count: 1, how: '1 coin at a general store' }
steps:
  - id: stake
    when: { stage: [1, 2], lacks: [Stake] }
    needs: { Beer: 1 }
    do: { talk: Dr Harlow, at: '3277,3492,0' }
    done: { has: { Stake: 1 } }
```

The next step is the first whose `when` holds and whose `done` does not. `stage` is the game's own number for how far the quest is. `do` is one of `talk`, `interact`, `use`, `take`, `kill`, `make`, `go`, `wear` and `owner`, or a short list of them. A fight can be done with a bow or spells (`by`), from tiles where the enemy cannot get at the character (`from`), and with a protection prayer (`pray`). `guides/README.md` says how to find such tiles.

`pnpm knowledge` checks (`packages/knowledge/guide-check.ts`) that:

- every character, item and thing exists, with the option that is used, near the place given;
- every place can be reached. This only looks at the first part of a step, and not at steps that say `near`;
- every answer to choose is in the scripts of whoever is talked to;
- every stage in the journal is covered by a step.

It does not notice a way that ends beside the place but behind a wall. `pnpm sim quests` does, because it plays every guide to the end. Both run in CI.

**The stage comes from the journal,** because the client is not told it. The harness runs the game's own journal script for every stage (`packages/knowledge/src/journals.ts`, with the interpreter in `runescript.ts`) and compares the text on the screen with the results. Where two stages have the same text, what the character has done and carries decides.

When a step fails twice, the skill ends and Qwen gets the guide and the script's excerpt, and works the step out with basic skills. When the quest has moved on after that, what worked is saved as a proposed fix, which the Progress tab shows for the owner to review.

**All 65 quests have a guide.** In the simulated game each leads to the end on several seeds, also when it is broken off a dozen times. Six of the first 13 have been done on the real server (section 13).

**Hard fights** have up to three ways, and what the character carries and can do settles which is taken:

- **By hand**, from `requires.combat`.
- **With a prayer or from a safe spot**, from the lower `requires.skilled`. Many creatures cannot get past a corner or a narrow bridge, and Protect from Melee, Missiles or Magic stops all damage of its kind here. 40 points last for about two minutes. Prayer potions, made at Herblore 38, make that longer. They are an aid and never required.
- **In both ways** at once, such as for the Jungle Demon of Monkey Madness: it is too wide for the bridges out of its hall, and Protect from Magic stops its spells.

Levels are the combat level that the game shows. The simulated character has the same level in attack, strength, defence and hitpoints; a real one with uneven skills may do better or worse.

**What a guide cannot promise:** other players, who take things or fight what is needed; steps that go by the tick, such as the storeroom of Eadgar's Ruse, when the connection is slow; and what the simulated game makes easier (section 14).

### 7.3 Training methods

A table of ways to train each skill: level, requirements, inputs, outputs, place, expected XP per hour and risk. It is not written by hand: `packages/core/src/methods.ts` makes it out of what the pack knows can be gathered, made, stolen, run, cast and buried (`World.resources`, `recipes`, `thefts`, `courses`, `magic`, `bones`; the last four are read by `packages/knowledge/src/training.ts`), and fights come from the lairs. So there is no code for any single method. The table is there to choose from: the model sees what suits the character now, what unlocks next and what is missing for it, and makes the choice. Expected rates are replaced by measured ones as the run goes on.

- **`METHODS`** in the state lists, for each skill that the objective still asks for, up to five ways that are open now, up to three better ones that come later, and what to fight with. Each says what it takes and gives, for how many times that lasts, what is `NOT THERE YET` with the price in the cheapest shop or who drops it, the quest before it, the risk, and the nearest place. With more than three skills at once each gets fewer lines. It is told once, and again when something changes. `lookup` gives the same for a skill or a method by name.
- **Magic.** Alchemy, enchanting, superheating, teleports and curses are methods. Enchanting and superheating are one method for each thing that they work on, such as "Superheat Item on Steel bar". A creature takes a curse only while the level that it lowers is whole, and gets back a point at every hundredth tick, so curses go from one creature to the next: in the simulated game Curse gave about 5,000 XP an hour on goblins, and Bind, which wears off sooner, 12,000. Charging orbs, Charge, Telekinetic Grab and Bones to Bananas are left out, as they need a certain place or thing.
- **Rates.** A guess for each kind of work (ticks for one time, how often it fails, how long a stun lasts) stands until a method has been done for some minutes. Then the measured rate replaces it, and the other methods of that skill are scaled by the same factor, because a server may give more XP than the original. The estimates for goals, the ways in the plan and the Progress tab use these rates.
- **Order.** The list begins with what can be begun at once or got easily, by XP per hour. That only decides what is shown first. What to do is the model's choice.

### 7.4 Ways to a goal

Most goals can be come by in several ways, and each way takes other things first. The `ways` tool traces a goal back to what there is and puts the ways side by side, each as calls in the order in which they are done, with its time and coins. `packages/core/src/ways.ts` does this for items and `trace.ts` for levels and quests, out of the same tables as the methods, so nothing is written by hand for any one goal.

- **An item**, such as "Bread" or "50 Law rune": buy, make, gather, steal, kill for it, or take it out of the bank. What a way takes is traced in the same way, down to picking the wheat, and the other ways to get each part are named below it. With a place, the way there counts, so a shop on the way wins over one that is a little nearer.
- **A level**, such as "magic 60": the methods, fights and quests that lead there. For what a method uses up, the ways to get that are traced too: for alchemy the runes, a staff in place of them, and what to cast it on.
- **A quest**: all quests that come before it, in an order that works, with the levels, and the ways to what each still needs.

What is not open yet is listed apart, with what it needs and how long that takes. Missing coins count as the time it takes to earn them (section 7.5). The order is by time and only decides what is shown first: the model chooses.

The three quickest ways are also told without being asked for where a job ends because something is missing (`quest_step`, `make`, `cast`, `shop`). In a recorded situation the model had gone from the Wilderness to Ardougne for bread, 13 minutes away, where making it took 5. With the shops and the recipe named in a sentence, it still went to Ardougne six times out of eight. With whole ways and their times side by side, it set out to make it nine times out of eleven, and once to Ardougne. Asked for magic 60, it called `ways` first in nine of eleven.

What can be had without a skill (`World.finds`, read by `packages/knowledge/src/finds.ts`) comes from the map and the scripts: what lies on the ground, plants that are picked, cows, sheep and mills.

### 7.5 Coins, and what is spare

On December 29, 2026, short of coins for dragon weapons, the model planned to sell its whole bank, 539 herbs included, which no general store even pays for. Nothing had told it another way: the harness itself named the dearest things in the bank as what could be sold. Now it says how coins can be earned, and what is left over.

- **`EARN`** in the state lists the ways to earn coins, by what each brings in an hour with all that it takes (`packages/core/src/earning.ts`): alchemy on what is spare, made or bought; things made or gathered for the shops that bring the most for the time, each until its price has fallen to half; pockets, stalls and chests; fights, for coins and for drops that no skill uses; and quests that pay coins. What is not open yet, such as High level alchemy before magic 55, is a line of its own, with what it needs and how long that takes. It is told once in a conversation, when the bank is known, and again when an alchemy spell opens or after 50 more levels in total. The strategist gets it too when it plans. `ways` gives the same for a goal such as "20000 Coins", and `shop` names the best few when there are too few coins.
- **`SPARE` and `NOT SPARE`** (`packages/core/src/uses.ts`). A thing is spare if no skill trains on it, by being used up or by what is made of it, no guide of a quest still to be done names it, and it is no tool, food, potion, rune, ammunition, or quest or clue item. One of each thing that can be worn is kept. Only what is spare is named as something to sell, and only that counts as a way to coins in `ways`. The line says what all of it brings in a general store and what alchemy would make of it, also before the level is there: 713 longbows and some armour were 5,100 coins in the store and 27,200 by High level alchemy.
- **What a sale costs in training.** Asked to sell what a skill trains on, `shop` says once which skill that is and how long it takes to get as much again, if that is more than ten minutes. Asked again, it sells: the choice is the model's. Where a small part of a stock is enough, it says how many would do.
- **What shops still have** (`packages/core/src/surplus.ts`). A shop pays less for each one that it has more than usual, down to a tenth of the value, and gets rid of them slowly: by the server's own code, a general store of one a minute, and a shop of what it trades in at the rate of its stock, which for raw swordfish is one in 29 minutes. So 35 swordfish keep a fishmonger's price down for some 17 hours. Until December 29, 2026, every price was that of a shop with nothing left from earlier sales, and the first load stood for all others, however many coins were wanted. Now `Player.surplus` remembers what each shop had too many of when its window was last open, also over a restart, and reckons what has gone since. All that is said of selling goes by that. `shop` says after a sale, and before the next one, what the price has fallen to and when it is back. `EARN` goes through one load after the other until there are enough coins, each for the shop that brings the most for the time by then, and names what the second one pays.

All rates are guesses from the same tables as the methods. What other players would pay is left out, because there is no trading.

## 8. The model

### 8.1 Why it was slow

Measured in milestone 0 on the owner's server (gufo 0.33.0, December 24, 2026), with 20 hand-written decisions in one conversation. Most likely cause first:

- **Large screenshots.** A 2560×1440 image is 3,622 tokens and takes 16.9 seconds. The 765×503 game canvas is 406 tokens and takes 0.8 seconds.
- **Thinking on open questions.** Asked to order five objectives, with no tools, it was still thinking when it hit a limit of 4,000 tokens after 83 seconds. Operator decisions are far cheaper, because the rules are short and a tool call is required: about 80 thinking tokens at the default effort.
- **Prompt cache misses.** With a clock in the system prompt, the delay before the first token grew from 1.1 to 3.2 seconds over ten turns, instead of staying near 0.6. The tool list comes before the system prompt, so it stayed cached; a client that also changes its tools pays more.

| Setting | Decisions | Median | 95th percentile | Valid calls | Sensible choices |
| --- | ---: | ---: | ---: | ---: | ---: |
| Thinking off | 20 | 1.6 s | 2.3 s | 100% | 80% |
| Default effort | 20 | 3.1 s | 6.0 s | 100% | 80% |
| `xhigh` effort | 6 | 9.6 s | 14.4 s | 100% | 50% |
| Thinking off, clock in the system prompt | 10 | 3.0 s | 4.3 s | 100% | 80% |

The default effort is not `xhigh`, as this plan first assumed: gufo adds no effort instruction unless one is sent. "Sensible" means the call was on a short hand-written list, so treat it as a rough guide. Six and ten decisions are small samples.

### 8.2 Expected speed

gufo publishes these figures for Flash-Next at `UD-Q4_K_XL`, with thinking off and its default draft model: about 1,600–1,700 tokens per second reading, and 48–59 writing new text for one user. They were measured on a newer chip than the Framework Desktop's Strix Halo, but gufo reports the two within about 5% of each other on the last build it measured on both.

A decision that adds 900 tokens and writes 120 should therefore take about 3–4 seconds, plus network time.

**Setup notes for this model**

- It uses 86–91 GiB of memory, so do not plan on a second model beside it.
- Check that the draft model (DFlash2) is loaded. It is what brings writing from about 35 up to 48–59 tokens per second.
- Check that the image projector (`mmproj-BF16.gguf`) is loaded. `/v1/models` says whether images are accepted.
- gufo's own quality report puts this model's image encoder slightly outside its accuracy limit on a test image. That is one more reason to use vision only as a helper.
- `--cache-disk` keeps conversations warm across gufo restarts.

**Targets:** operator decisions under 10 seconds at the median and under 20 at the 95th percentile. Character idle for less than 10% of play time.

The first target was 5 seconds, without thinking. From December 27, 2026, the operator thinks for up to 600 tokens before it decides. On the decision set (section 14) that took the median from 2.8 to 9.8 seconds and the 95th percentile to 17.8, for 74% sensible choices instead of 62 to 64%. A wrong job costs minutes, and most of the wait is hidden by deciding ahead (section 8.5).

### 8.3 Request rules

| Rule | Reason |
| --- | --- |
| Thinking on, with `reasoning_budget_tokens` set: 600 for the operator, more for the strategist. Off only for looking at a screenshot. | Effort is part of the prompt, so keep it constant within a conversation. |
| `max_tokens` is the room for the reply plus the thinking budget. | gufo counts both together, and otherwise cuts the call off in the middle, which makes it invalid. |
| Operator and strategist are separate conversations. Run gufo with `--sessions 2` or more. | Each keeps its own warm cache. |
| Only append. Never edit or remove earlier messages. | One change reprocesses everything after it. |
| No clock, coordinates or other changing data in the system prompt. | Same. |
| Send new state as `user` or tool messages, never `system`. | gufo moves later system messages to the front for Qwen, which forces a full reprocess. |
| Keep the tool list fixed, in the same order. | Tools are part of the prompt. |
| `tool_choice: "required"`, `parallel_tool_calls: false`, `strict: true` | gufo then constrains output to valid calls. In strict schemas every property is required, so use null for optional ones. |
| Always send `model`, taken from `/v1/models`. | gufo 0.33.0 refuses requests without it, although its newer documentation calls it optional. |
| Send the 765×503 canvas, never a larger image. | Section 8.1: 0.8 seconds against 16.9. |
| Vision goes in a separate one-off request whose text answer is added to the main conversation. | Images stay out of the long history. |
| Stream, and cancel by disconnecting when a reply is no longer wanted. | gufo stops work when the client disconnects. |

Start a new conversation when an objective ends or the prompt passes 45,000 tokens (24,000 at first, which let a new one last for only a few decisions, since it opens with about 13,500). Open it with the system prompt, the current objective, and a short summary written by code from the database, not by the model: the last twelve jobs, each with the reason that was given for it and how it ended.

This is wrapped in a `ModelProvider` interface, with one adapter (`packages/model/src/openai.ts`) for all servers:

- `reasoning_budget_tokens`, `reasoning_effort`, `parallel_tool_calls` and `stream_options` are left out from then on when a server refuses a request and names them. Everything else has to be understood.
- Only gufo has `/ready`. What other servers answer there is ignored, except that they are still loading.
- `MODEL_NAME` chooses between several models, and `MODEL_API_KEY` is sent as a bearer token. Both can also be set in the app, which keeps the key encrypted and never sends it to another address than the one it was entered for.
- The app says what answers, and warns if that is not Flash-Next on gufo (`isTuned`).

On December 28, 2026 this was tried with gufo and with a stand-in that refuses fields and wants a key. No other real server has been tried.

### 8.4 Failure handling

| Signal | Action |
| --- | --- |
| 503 with `Retry-After` | Loading. Poll `/ready`. |
| 429 | Back off and retry. |
| Connection reset on a reused connection | Retry once. gufo closes idle connections after 5 seconds. |
| `finish_reason: "length"` or invalid arguments | Retry once with the error added, then use the fallback. |
| No answer for 60 seconds (operator) | Cancel and use the fallback. |
| Server down | Finish the current skill, then follow the fallback policy. |

**Fallback policy:** continue the current objective with the last method that worked for up to 30 minutes, then go to a bank and log out. Try the model every minute and resume when it returns. Without a model address the same happens.

gufo has no authentication, so keep its port on the home network.

### 8.5 Operator

The operator is called only when a decision is needed: a skill ended, a dialogue choice has no known answer, something unexpected happened, or the owner sent a message.

**Decide ahead.** When a skill is about 80% done, ask for the next one early. Accept a queue of up to three skills, each with a condition for when it still applies. This is what hides the model's delay.

What it sees, as compact text of about 400–900 tokens:

```
OBJECTIVE Mining to 30 (now 21, 61%). Then: Doric's Quest.
LAST gather iron_ore → done: 27 ore in 6m10s, +945 xp
YOU (3285,3368,0) Varrock east mine · HP 24/24 · run 71% · not in combat
BAG 27/28: iron_ore×27, bronze_pickaxe
NEAR n4 Guard lvl21 (6 tiles) · l2 Iron rocks [Mine] · l9 Copper rocks [Mine]
SCREEN no dialogue, no window
NOTES bank: Varrock east, 71 tiles
```

**What the goal asks for.** How much is left, what that takes, how it can be done and when it is done all hang on what code takes the goal's words to mean. Rules read the plain ones (`parseGoal`). Where they leave words over, the model says once, with the tool `goal`, which levels, amounts and quests are meant, whether one of them is enough, and what fits in none of these (`reading.ts`). Code checks that such things exist, and keeps the answer.

**What the goal still takes.** `STILL TO GO` is a line of code's own arithmetic for every level and amount that is asked for (`account.ts`). It takes what the last jobs of the same kind really brought and used up, and says what the rest takes at that rate: the time, and each thing with how much of it is in the bag and the bank, and whether that is ENOUGH. It also says when the last jobs brought nothing of what is asked for. The same figures are used wherever something is given away: a sale that would leave less than the objective takes is held back once, with the numbers, and then done if it is asked for again.

**Prices** move with each one that is bought or sold. Every price that the model is told is reckoned over the whole number (`prices.ts`), and a sale stops when the shop pays nothing.

**The queue.** After a short job, such as a trip to the bank, the model is asked at once for the next one, up to three. After a long one, such as gathering, it is not: that job asks for its own successor when it is nearly done. Every job has a field `only_if`, which is null or one check that code can make: `Raw lobster >= 10`, `bank Coal < 5`, `hitpoints >= 20`, `cooking >= 40`, `free slots >= 5`. It is checked when the job's turn comes. If it does not hold, or the job before did not end well, that job and all after it are dropped, and the model is told so. A `wait` means that nothing more is to be chosen ahead. `lookup`, `look`, `remember`, `ask_owner` and `tell_owner` do nothing in the game, so they are answered at once, also while a job runs.

**Thinking a running job over.** A job may run for hours, and what it was chosen on does not stand still. So the model is asked, while the job goes on, whether that is still the best way when the owner has said something, when the plan has new steps, when a level has made another method the best one or has risen by five, five minutes after play was taken up again, and every half hour in any case. It is told what has changed and how the methods compare now. `wait`, or the same job again, lets it go on, except for a fight with other `loot`, `bury` or `meals`; any other job stops it at once and takes its place, along with all that was queued. That is no failure, and leaves nothing under `UNFINISHED`. Until December 27, 2026, a job could only end by itself: the model agreed with the owner that another target was better, and went on with the old one.

**What the owner says** is told to the model at once, in the middle of any job. It has to call `tell_owner` before anything else: another job is sent back twice. Right after that it is asked whether the running job is to go on. The strategist thinks the plan over with it, and both keep what the owner said for a day. What was said about a goal of the owner's ends with that goal: once it is done, given up or deleted, the model is not reminded of it any more, and only the next plan still hears of it. What is said while the model follows a goal of its own is about play in general, and stays for the day. Until January 1, 2027, all of it stayed, and the model was told for hours that logs were in the bank that it had long used up. On the Steer tab the owner can also delete messages and what the model has noted with `remember`; the conversation then starts anew, as it still has them in it.

Its tools are the skills in section 6, plus the following:

| Tool | Use |
| --- | --- |
| `lookup` | Search the knowledge pack |
| `ways` | Trace back from a goal: every way to get an item, reach a level or complete a quest, with what comes first (section 7.4) |
| `look` | Ask a question about a screenshot |
| `remember` | Save a fact or lesson |
| `finish_objective` | Claim completion; code verifies the levels and the amounts to gather, counted since the goal was given |
| `request_replan` | Send the problem to the strategist |
| `ask_owner` | Ask a question and carry on with something else |
| `tell_owner` | Answer a message from the owner |

Every tool call has a `why` field of at most 20 words, which is shown in the app. Keep the total number of tools below 30.

### 8.6 Strategist

Code (`packages/core/src/strategist`) does the arithmetic and Qwen makes the choice. The planner knows what each quest with a guide asks for, and works out which quests and levels are possible now. It gives the strategist up to eight candidates with estimated time, benefits, what is still to be brought, and risks. Times for levels come from the measured experience per hour, or else from a guess. Qwen orders the next three to five, says why, and writes a few steps for each. It has a conversation of its own, with thinking limited to 2,000 tokens, and three tries to give a plan that can be used.

**Goals of its own.** What comes first may be in no candidate, so the model may also put a goal into its own words (`N1`, with `goal`), such as a quest that the owner asks for or a part of what is running. Code checks that the quest exists and that the goal is not reached already. Quests that the owner has named within the last day are always among the candidates, with what stands before them, even if they cannot be begun yet. Until December 29, 2026, the strategist could only choose from the list: the owner asked for Lost City, which was not on it for want of 5 crafting levels, so the model wrote the quest into the steps of "Get 60 Attack and 60 Strength and 60 Defence", and the operator, which works for the words of the objective, went on fighting. A goal that the owner has set is still never put off by the model.

It runs when the plan is empty, an objective finishes or fails, the character dies, or every six hours. An objective that goes on for three times its estimate, and at least an hour, is looked at again too: the strategist keeps it or puts it off. The next objective begins at once from the plan there is, while a new one is being made.

**Planning within an objective.** For an objective such as "40 Fishing" the strategist gets the methods up to that level, with their levels, XP, equipment and costs, and writes a short plan, for example: net to 20; meanwhile earn the price of a fly fishing rod and feathers; buy them; fly fish to 40. The plan is saved and shown in the app and to the operator. Each job ends where the next step begins, not at the final level. The steps are looked at again when a method unlocks or a job fails, which is also how missing money or equipment shows, at most every ten minutes, while the next job runs. For that the strategist has a smaller question with a tool of its own (`steps`): the model keeps the steps or writes new ones, and the rest of the plan stays. After a death the whole plan is thought over.

Suggested default order: Tutorial Island, early free quests, basic combat and gathering levels, coins and equipment, quests as their requirements are met, then 99s with the slowest skills spread out to avoid months of one activity.

### 8.7 Vision

Use a screenshot only when:

- an unknown window is open and its text does not explain it;
- a puzzle's answer is not in the state;
- a skill has been stuck twice;
- Qwen or the owner asks.

`look` sends one picture with the question as a request of its own, so that the conversation stays text. The canvas goes as a PNG at its own size, 765×503. The twelve closest things carry their ID as a label, such as `n4`, and the answer uses those. The page works out where they are with the same sum as the client's `getOverlayPos`. That function itself is right only while a frame is being drawn.

**Questions to the owner.** `ask_owner` saves the question, shows it on the Now tab and sends a notification. At most three can be open for a goal. The model sees its open questions with every state, and is told the answer with the next one. Question and answer count only for the goal that they were asked for: they are shown with their age, kept while that goal is put off, and dropped when it is over, or the owner replaces it.

## 9. Memory and progress

One SQLite database per server, `servers/<server>/harness.sqlite` in `~/Library/Application Support/lostcity-harness/`. Beside it are `heartbeat.jsonl` (one line a minute), `journeys.jsonl`, `recordings/` and `screenshots/`.

| Table | Contents |
| --- | --- |
| `objectives` | Goal, source (Qwen, owner or code), status, reason, times |
| `decisions` | Input, tool call, `why`, latency, tokens, cache hits |
| `skill_runs` | Parameters, result, XP, items, coins, duration |
| `events` | Level-ups, quests, deaths, random events, disconnects |
| `facts` | Dangers met and lessons saved, with place, how often and last use |
| `memory` | Unfinished work and what else must survive a restart |
| `questions` | What Qwen asked the owner, and the answers |
| `goals` | What comes after the objective, in order, with the reason and steps |
| `owner_steps` | Steps of quests that wait for the owner |
| `messages` | What the owner and Qwen said to each other, with the goal it was about and whether that is over |
| `fixes` | What worked where a guide did not |
| `progress` | XP per skill and quest status, every 10 minutes |
| `bank` | Last seen contents and time |

- Show Qwen only facts that match the current objective, place or NPC, at most ten.
- Let facts expire or be contradicted. A wrong lesson must not last for months.
- Keep detailed logs for 14 days and summaries for ever. `clean-up.ts` removes old screenshots and recordings and shortens the heartbeat to 60 days, at the start and once a day, for every server that was ever played on. The store clears old traces itself.
- Save a full trace (snapshot, prompt, reply, result) for each decision in that window. It is needed for debugging and for test fixtures.

## 10. The app

**Built so far:** all tabs below, the live game, the four controls and taking over. On the Steer tab the owner sets a goal, for now or for later. So are the menu bar icon and the notifications for a death, a quest completed, a step that waits for the owner, no progress for 30 minutes, a model that stays away, and needing the owner; the same kind comes at most every 10 minutes. The Model tab shows the delay, the writing speed, the cache hit rate and the errors since the app was started. The Now tab also shows Qwen's questions, with a field for the answer, and the time since the last progress. In Settings the owner sets the steps of the no-progress ladder and for how many days records are kept, and turns on the overlay: the way ahead as dots, and a ring with a name around the target. It is drawn on a canvas of its own over the game, so it is in no screenshot.

**Main window**

- **Left:** the live game, scalable, with an optional overlay showing the current target and route.
- **Right, tabs:**
  - *Now:* objective, plan, current skill with progress, Qwen's last reason, time since last progress, and steps waiting for the owner.
  - *Steer:* chat with Qwen, plus a goal queue to reorder, add to or delete from, and what Qwen has noted, to delete what is wrong.
  - *Timeline:* decisions, level-ups, deaths and quests; click one to see its trace.
  - *Stats:* the character's levels, as in the game's own tab, with the XP left to the next one. Health and prayer show above the tabs all the time.
  - *Progress:* quests done, all skill levels, XP per hour, estimated time to finish.
  - *Model:* delay, tokens per second, cache hit rate, errors.
  - *Settings:* server address, model address, account, thresholds, retention.
- **Top bar:** Run, Pause, Take over, and Stop safely (go to the nearest bank, for at most 4 minutes, then log out). Quitting the app logs out on the spot.

**Menu bar icon** with status and the same four controls, so the window can stay closed.

**Notifications** for a quest completed, a death, a step waiting for the owner, needing help, or no progress for 30 minutes.

**Steering.** A message from the owner reaches the operator at its next decision. "Do it now" interrupts the current skill. Goals from the owner come before Qwen's own.

**Taking over.** While the harness plays, a transparent layer blocks mouse and keyboard input to the game, so a stray click cannot disturb it. "Take over" stops the skill, sends no more actions and removes the layer. "Hand back" takes a fresh snapshot and tells Qwen what changed while the owner was playing.

**Account.** Keep the password encrypted with Electron's `safeStorage`. Never put it in a log, trace or prompt. With the server's current settings, an unknown name is registered automatically at first login, so check the spelling. The app uses this to create the AI's account: the name comes from `ACCOUNT_NAME`, or the model picks one if that is not set, code makes a random password that the model never sees, and a taken name is replaced by another unless it is set in `.env`. A saved account is never removed, because its password exists nowhere else. Names have up to 12 characters and passwords up to 20.

## 11. Staying up for months

A supervisor owns one state machine: `starting → logging_in → playing ⇄ paused / owner_control → recovering → logged_out`. It is built (`packages/core/src/supervisor.ts`).

| Failure | Response |
| --- | --- |
| Connection lost | The client reconnects itself. If that fails, log in again. |
| "Already logged in" (5) | Wait 60 seconds and retry. Seen in the prototype. |
| Login limit (16) | Back off. The server allows four attempts in 15 seconds per device and 29 a minute per address. |
| Version mismatch (6) | Stop and notify: the pins need updating. |
| Server restarting | Poll it and log in when it answers. |
| Game page crashed or loop stalled for 10 seconds | Reload the page and log in. |
| Core crashed | Restart it and restore the objective and plan from the database. |
| Mac woke from sleep | Check the connection, then recover as above. |
| Memory growth | Go to a bank once a day, log out, reload the game page and log in. |

**No-progress ladder** (`packages/core/src/operator/progress.ts`). Progress is XP, more of an item than ever before in the bag and the bank together, a new part of the map, something not heard before in a conversation, or a step of a quest or a part of one. What random events give does not count. Time without the model does not count against the objective.

1. After 5 minutes without any, tell the operator so and ask it again. A skill that is still getting closer to its end is left alone.
2. After 15, start a new conversation with the failure history and the demand for another way, forget unfinished work, and ask the strategist to look at the plan again.
3. After 30, give that objective a rest of 24 hours, notify the owner, and go on with the next one in the plan. Then try the objective again. A new goal from the owner ends the rest.

The harness never waits for a person. Asking for help always comes with switching to other work.

**Guardrails in code, not in the prompt** (`packages/core/src/guardrails.ts`): never drop or sell coins, the last tool of a kind or anything worth 1,000 coins or more, and stay out of the Wilderness unless the objective names it, or a step of a quest guide is done there, which the risks of the guide then say. Whatever else the harness knows better than the model is said, not enforced: the model gets a fact once, and may still insist. Training a skill that the goal does not ask for is one of these, and while the character is too weak to fight, the state names the other parts of the goal that can go on. Each objective has a time budget (section 8.6); one from the owner has none.

## 12. Steps the owner does by hand

The harness has no trading code at all. It ignores every trade and duel request, and no tool or skill can start one.

Two quests cannot be finished alone, two more depend on them, and one can come to need somebody:

- *Shield of Arrav:* each gang gives a different half of the shield, and the curator needs both.
- *Hero's Quest:* needs a member of the other gang to get the candlestick, and requires Shield of Arrav first.
- *Legends' Quest* and *Throne of Miscellania* both require Hero's Quest.
- *Tai Bwo Wannai Trio:* only if the one Karambwan that its guide gets burns. Another one takes fishing 65, or another player.

**How it works**

1. Guides mark such steps with `owner:` and plain instructions and the check that proves the step is done, usually an item in the inventory.
2. Qwen plays the quest up to that step. The app then notifies the owner, lists the step under "Waiting for you" and works on other objectives. It never idles while waiting.
3. The owner presses Take over, does the step with a second account, and presses Hand back.
4. The harness checks the result. If the step is done, it continues the quest; if not, it says what is missing.

Until the owner acts, the other quests that do not depend on it and all skills go ahead. The planner says of Shield of Arrav what waits behind it, so that the strategist can put it early.

## 13. Milestones

Each ends with something that can be shown working. Do not start one until the previous one passes.

### M0. Measure the model
A command-line script that sends 20 recorded decisions to gufo and prints delay, tokens and cache hits, with thinking on and off.
**Done when** the median is under 5 seconds with thinking off, at least 95% of replies are valid tool calls, and the second and later turns show cache hits. This also confirms or corrects section 8.1.
**Passed** on December 24, 2026: median 1.6 seconds, 100% valid, cache hits on all 19 later turns. The decisions are hand-written, since nothing can be recorded before M2.

### M1. Client in a window
Build pipeline, proxy, Electron shell, login, live view, Pause and Take over.
Includes the server settings and the address check from section 4.6.
**Done when** the character stays logged in on the owner's server for 30 minutes with the window closed and the screen locked, the loop rate stays above 45 Hz, and all address tests pass.
**Passed** on December 24, 2026, by the owner's decision. The title screen loads from the owner's server, and login, reconnecting, Take over and hidden running were tested against a local stand-in. On the real server the account was created and logged in. It then stayed logged in for over 30 minutes with no reconnects and the loop at 48.4 Hz or more. The longest stretch with the window closed and the screen locked was 16 minutes, not 30; the owner accepted that because it is longer than both idle limits and showed no throttling. On December 25, 2026, after a night of ten hours without a reconnect, at 47.5 Hz or more and without memory growth, the owner declared the milestone complete.

### M2. Bridge
Snapshots, events, actions, settling, recorded fixtures.
**Done when** a script with no model finishes Tutorial Island using only bridge calls.
**Passed** on December 24, 2026, by the owner's decision. On the owner's server the script took a new character from the first instructor to Lumbridge in about 14 minutes, using only bridge calls. It needed the owner's help twice: to turn on run, and at the rats that must be shot. It also went back and forth through one door for about 15 seconds before finding the way by itself. All three are fixed and tested against fakes or the recording, but no run has yet finished without help. Only a new character can show that.

### M3. First skills and the operator
`travel` (local only), `talk`, `interact`, `bank`, `gather`, `fight`; runner, stuck detection, operator loop, deciding ahead, the Now and Timeline tabs.
**Done when** Qwen, told "get 15 Mining and 15 Woodcutting", does it without help, with under 10% idle time.
**Passed** on December 24, 2026, by the owner's decision. In a simulated game made from the real map files, the real model reached the goal in every run, also with genies and lost axe heads. The first try on the owner's server (December 24, 2026) ended in a death: danger made it give up on banking, it could not eat while running away, and it did not know that it had died. Since then unfinished work, dangers and lessons are kept in the database and shown with every state (`UNFINISHED`, `REMEMBER`, `DANGER`), walking goes round dangerous creatures, and code fetches what is lost at a death, which was planned for M5. The second try, the same day, reached the goal after about 66 minutes, with about 1% idle time and the owner's help once, to get out of a swarm. Watching it led to these changes, which had not been tried on the server when it passed: `gather` banks everything but its tool and food and fetches its tool from the bank by itself, the road from the Varrock west mine goes straight north to the west gate, a loading screen no longer ends the job at hand, the character walks away from swarms, a job towards a level goes on by itself after a pause, a few items are not worth a bank trip, and the model is told how much experience is left to a level. Idle time is the share of playing time with no skill running, plus `wait`. For now the operator chooses one skill ahead, not three; travel used a short hand-written list of places and roads until M4; and a model that stays away is covered by repeating the last good skill, while logging out after 30 minutes comes with M5.

### M4. Knowledge and world router
Content build, `lookup`, global routing with doors, ladders and boats.
**Done when** 50 random pairs of places reachable by a low-level character are travelled with at least 48 successes.
**Passed** on December 24, 2026, by the owner's decision after 17 journeys instead of 50. No more journeys are owed. In a simulated game made from all the map files, with doors that others open and close, 91 of 92 random journeys between named places arrived for a level 3 character with 200 coins among creatures that attack, and 51 of 51 without them. What fails is death on the way to places such as the Black Knights' Fortress. The real model used `lookup` and `travel` to visit places in Falador, Al Kharid and the Dwarven Mine that it had not been told about. `pnpm journeys` runs the test on the real server: 50 journeys one after another between random places that can be reached without paying and without much danger, which leaves about 45 places, all east of White Wolf Mountain. It may still pay the toll to Al Kharid where that is shorter. The results go to `journeys.jsonl` beside the other records. The first run, started on December 24, 2026, showed that the way into the Lumber Yard, a broken fence, was missing and that stopping outside it counted as arriving. Both are fixed, and such arrivals are taken out of the results at the next start, which left 11 of 11. Journeys that a loading screen interrupted were dropped without a result, at least five in the first hour; now they go on.

### M5. Unattended running
Reflexes, random events, death recovery, supervisor, no-progress ladder, notifications, menu bar.
**Done when** it runs for 72 hours without help, surviving a server restart, a gufo restart, a network drop and at least ten random events.

**Passed** on December 25, 2026, by the owner's decision, without the 72 hours, after a night of ten hours on the owner's server. The owner put M5 before `make`, a wider `gather` and planning within an objective. `shop` had no milestone. It was built during M5, because a pickaxe lost at a death had blocked mining on the owner's server. In the simulated game, without a pickaxe, the real model bought one and mined on. With coins it sold nothing, and without any it sold five ore for three coins, because the harness says whether the coins are enough. On the owner's word, what code used to decide for the model was handed over the same day: whether to go back after a death, what to train while an objective rests, whether a place far from a bank will do, and how many coins to keep. `gather` was moved onto the knowledge pack the same day. In the simulated game the real model then bought a net and fished to levels 20 and 25, though it sometimes looked for a bucket that nobody needs.

Sections 6, 8.4, 10 and 11 say what it does. In the simulated game the character deals with all twelve kinds of random events, at work and on the way (`pnpm sim events`). On December 24, 2026, `pnpm sim soak 72 --seed 11 --seconds 3400` got through 72 hours, which take about 15 minutes: every day a server restart, a network drop, a stuck page and two hours without the model, and once a goal that nobody can reach. There was one death among about 1,000 random events, and at most 59 minutes without experience while there was a goal. It does not show the daily page reload, because the stuck page is reloaded before a day has passed; only a unit test does. Earlier runs showed four faults, now mended: without a goal the reflexes were off, so the character died of random events; what random events gave passed for progress, so a hopeless goal was kept for ever; nobody looked after the character during breaks, so strange boxes filled the bag; and a mime or maze that came in the middle of running away ended the job.

**Not tried on the real server:** every random event but the swarm and the friendly visitors, poison, teleports, and the messages that go with them; prayers, which the bridge reads from the buttons in their tab; and fights from a place that the enemy cannot get to. The simulated game has poison and teleports, with the numbers of the game's own scripts.

### M6. Strategist and quests
Dependency graph, planner, guide drafting and checking, `quest_step`, Progress and Steer tabs.
**Done when** Cook's Assistant and nine more free quests are completed from an empty plan. Then extend to all quests, reviewing guides in batches of ten, with the "Waiting for you" list for owner steps.

**Result so far** (December 26, 2026): in the simulated game, with experience at ten times the normal rate, the real model did this three times, with different seeds. The first two runs had the guides of 13 free quests, the third those of all 65.

| Seed | Quests done | The tenth after | Whole run | Deaths |
| --- | --- | --- | --- | --- |
| 10 | 11 | about 6 hours | 14.7 hours | 2 |
| 11 | 12 | about 8 hours | 13.6 hours | 1 |
| 12 | 19 | about 3.5 hours | 27.4 hours | 1 |

Hours are game time. The second run finished every quest that had a guide then, except for Shield of Arrav, which came as far as the part that waits for the owner in all three. The first did not finish The Knight's Sword. The third did 14 quests in the first five and a half hours, then spent 19 hours on Herblore 20 without knowing where herbs come from, and then did five more in two and a half hours. Since then the model is told who drops herbs and which quest gives the first levels of a skill, and it can identify herbs. With that it went from Herblore 1 to 20 in 1.6 hours, starting with good combat levels. In that run the simulated bank still turned all herbs into Guam leaf, so it would take somewhat longer now. It was still going on when it was stopped, and none of the hardest quests came up. Five runs before them, with bugs that are mended now, finished 4, 6, 8, 5 and 8.

**On the owner's server** (December 26, 2026), with the first 13 guides: the five quests that the owner named, Cook's Assistant, Doric's Quest, Romeo & Juliet, Rune Mysteries and Sheep Shearer, were all done in 71 minutes. Later that day the model chose Vampire Slayer by itself, trained for it and finished it.

In the night to December 27 it did three more that the owner named, in 75 minutes: Ernest the Chicken, Witch's House and Waterfall Quest. The next, Fight Arena, is the first that it could not do: it was still open after four hours and four deaths. The model went in at combat level 40 with Magic 4, though it was told that the fights go well from combat level 97, or from 46 with Magic 13 and the runes for Fire strike. It beat the first two opponents, took no more than about 5 of the 116 hitpoints of the third, and then trained melee rather than Magic, which is the short way. That is a good case for the methods of M7: which skill to train for a fight, how far, and what it costs.

What those runs taught:

- A quest step is often broken off, because the character flees, or the model turns to something else. A step that leads through locked doors must go on in the middle. `pnpm sim quests --broken` breaks every guide off a dozen times.
- A question left open must not stop other jobs. To walk off closes it, in the game too.
- Twenty-two items are all called "Key". With the key from Shield of Arrav in the bag, Ernest the Chicken never looked for its own. The harness gives each a name of its own (`namesakes.ts`), and `pnpm knowledge` checks them.
- Shops keep few of what they sell, and get more slowly. The model is told how many and how soon.

### M7. All skills to 99
Methods for all 19 skills, remaining skills, equipment and money planning.
**Done when** each skill has gained at least five levels unattended, and measured XP rates drive the estimates.

**Passed** on December 27, 2026, by the owner's decision, without all 19 skills having been trained on the real server. There 14 had gained five levels or more by then, some of them partly from quests: all but ranged, firemaking, smithing, herblore and agility. No more are owed; what goes wrong is mended as it is found.

Built on December 27, 2026: the skills `cast`, `thieve`, `agility`, `pray` and `train`, fighting with spells and bows for training, the methods (section 7.3), planning within an objective (section 8.6), and goals such as "all skills to 99". `pnpm sim train` lets each skill gain five levels by a method, 27 stretches in all, at the original XP rate.

What the simulated runs taught:

- Guards at the stalls of Ardougne chase weak thieves away, so that a character of level 10 hitpoints has to stop after a few minutes. With 40 in the fighting skills it works. Waiting until nobody looks doubles the time, which the guess for guarded stalls now counts.
- An obstacle can give its experience up to 12 ticks after the character has stopped.
- A bow in the hand was taken off for any sword in the bag. What is held to fight from afar is now left where it is.
- The real model, asked for prayer, went to Karamja for monkey bones, because the methods named who drops them but not how far away that is. They now say how many steps it is, and that a rate only holds once everything for it is there. In the next run it went to the chickens nearby.
- Four short runs with the real model are all there have been. It used `thieve`, `agility`, `pray` and `fight` with a spell; `cast` and `train` it has not chosen yet.

The numbers for stealing at higher levels are guesses in the simulated game, which does not know who looks where.

**Flinching.** The first try at Holy Grail on the real server failed on the Black Knight Titan (level 120), as the character stood in front of him at combat level 43 until its food was gone. It now flinches him: whoever is struck needs half the time of a blow before it strikes back, and by then the character is out of its reach. In the simulated game he never lands a blow, even against combat level 20, and the fight takes 10 to 30 minutes. The tool `fight` has the same as a choice for any creature, `flinch`. `World.snags` finds the places near a creature where it gets stuck one dash short of the character, with doors open or closed, for a bit less than half of all lairs. Tried there at combat level 43 without food, it killed three ogres, paladins or guard dogs in a row for 0 to 6 hitpoints, where standing in front of them ended in flight before the third. A kill takes three to five times as long. In one of two lairs each of ogres and paladins, and in both of the Black Knights, it did not work, because several attacked at once or nothing held them back, and the fight ended with those words. When the character has to run from somebody who could be flinched, it is told so. For this the simulated game had to give creatures their turn before the player, as the real one does. It has not been tried on the real server yet. On the way, a bag full of food turned out to keep the character from ever picking up the Grail bell; a meal now makes room for what a guide has it take. In Shades of Mortton, shades broke off the same talk again and again until the step failed; the character now turns on whoever stands beside it after two talks that ended so. The real model rarely chooses it: told after a lost fight that flinching takes no food, it went for food first in nearly all of 24 tries, and flinched in one, with nothing in the bag or the bank.

**Weapons and ways of fighting.** The pack has the game's own numbers for everything that can be worn (`World.wearables`: bonuses, speed, buttons, levels and quests) and what each creature is guarded against (`World.foes[..].guard`), and `packages/protocol/src/combat.ts` has the game's formulas, which the simulated game uses too. What is put on by itself, and `GEAR`, go by those numbers instead of by names, so a dragon longsword is no longer swapped for a bronze dagger. The model reads in `FIGHT`, in `lookup` and after a lost fight how much damage a minute its weapon does to somebody, and what they are weakest to; `fight` says once for each such weakness if another weapon would do better. The choice stays with the model: what it puts on with `equip` is not swapped back. Of two buttons that train the same skill, such as slashing and crushing with a battleaxe, `fight` presses the one that this creature is guarded against less. The simulated game now has the buttons of the weapon in hand and goes by the one that is pressed, where it used to take the best of all three ways. Told that a mace would do more damage to skeletons than its scimitar, the real model put the mace on in 6 of 6 tries. With the simulated blows as they are now, Dragon Slayer failed in 3 of 12 broken-off runs, against 2 of 12 before.

**Armour against spells.** Until December 29, 2026, armour went by what it does against blows and arrows only, and dragonhide was not even taken for armour, so rune was worn against wizards too, which is worse there than nothing. The pack now has with what each creature attacks, read from its scripts: blows, arrows or spells, against which defence, and how well (`World.foes[..].attacks`). The model reads it in `FIGHT` and `lookup`. Before a fight with somebody who casts spells, `fight` says once what in the bank or a shop keeps them off better, with the share of attacks that gets through for each, and `quest_step` does so for what there is in the bank. What of that is in the bag is put on for the fight, in place of metal, and the metal goes back on with the next job. Against blows and arrows nothing changed. Dragonhide that is worn together with a bow is left on. Forty dark wizards in the simulated game took 17 hitpoints from a character in dragonhide, and 43 from the same one in rune. The four colours of dragonhide have one name in the game, so all count as the green one, the weakest.

**Staves and spells in fights.** The pack knows which runes each staff stands for (`Wearable.gives`), battlestaves, mystic and lava staves included, how hard each spell hits, and the buttons with which the game casts a spell by itself (`World.autocast`). With a staff in the hand, `fight` with style magic chooses the spell there and turns that on, so that casts follow each other without pause and hit back too. Without a staff, for the few spells that have no such button, or if the game does not do it, each spell is cast by hand as before. A fight by hand with a staff turns it off again. A staff that gives some of the runes of the spell goes into the hand by itself, out of the bag, or out of a bank that is near or visited anyway, and then none of its runes are fetched; the report says which weapon it took the place of. One that the model has put something else on for stays where it is (`Player.passed`). Before runes are bought that a staff of the character's own gives, the model is told so once, and `equip` refuses two things for the same hand. On December 27, 2026, on the owner's server, the model had bought a Staff of air and queued the fight at once, taking the staff for ready, and `fight` banked it and fetched air runes. The model reads the damage a minute of its best spell beside that of its weapon, and before a fight with spells it is told once of a staff that would save more runes, and of metal armour that spoils their aim. In the simulated game, eight goblins took 100 ticks with a staff and 115 without. The real model put on the staff in 4 of 4 tries when told so. `equip` can now also take things off (`take_off`), and told how badly metal armour makes it miss, the model did so in 3 of 4 tries; what it takes off stays off. Not yet tried on the real server.

**One target at a time.** With spells cast by hand, each cast looked anew for the nearest one to fight, and so went from one to another. A fight now stays with whoever it has begun with until that one is dead, cannot be hit, or the character has to run away, unless somebody else attacks where only one may fight at a time.

### M8. Finish
Signed app, start at login, log clean-up, documentation for other users, including the self-hosted-only rule. Any OpenAI-compatible model server can be set, with a warning that speed and quality were tuned for Flash-Next on gufo.
**Done when** it runs for 14 days with fewer than one request for help a day.

**Built** on December 28, 2026:

- **The app** (`apps/desktop/package.ts`, `pnpm package`): `release/` gets an app that needs no Node. On macOS it is signed for the computer it was made on, or with the certificate given by `--sign`, and notarized with `--notarize`. Neither of those two has been tried, as that needs a Developer ID certificate. It has the same name inside as the one run from the source, because the key for the saved passwords goes by that name.
- **Start at login** is a setting of the packaged app only: from the source, macOS would start a bare Electron. On Linux it is a file in `~/.config/autostart`. The macOS side has not been tried.
- **Login keys, other model servers and clean-up:** see sections 4.3, 8.3 and 9.
- **Linux:** the app builds and runs there, and passwords go to the desktop's keyring. Without one they are only saved, unencrypted, when the app is started with `--password-store=basic`.
- **Docker** (`Dockerfile`, `compose.yaml`, `docker/`): the app on a virtual screen (Xvnc), which noVNC shows in a browser. Chromium's sandbox is off there, because it needs rights that Docker does not give; the container has no capabilities and no root instead. On `docker stop` the app logs out before it quits. Without a graphics card and on an Apple chip, the loop ran at 48 to 49 Hz with about a quarter of one core, the same rate as on macOS.

In a container and against a server built from the pinned commits, a new character was created, logged in, and played Tutorial Island by script across several restarts of the container. A server with a login key of its own was tried too. The 14 days have not begun.

## 14. Testing

There is no separate test world by the owner's choice, so most testing must not need a server.

**The simulated game** (`packages/sim`, `pnpm sim`) stands in for the client and the server on the real map. It knows walking, doors, ladders, ships, tolls, banks, shops, mining, woodcutting, fishing, creatures that attack and poison and that chase by the game's own rules, so that they get stuck where they would in the real game, prayers, teleports, death, and with `--mishaps` every kind of random event. What is made with one click each runs from the game's own scripts, with their pauses. `pnpm sim journeys` tests routes, `pnpm sim travel` one of them, `pnpm sim events` each random event, `pnpm sim soak [hours]` days of unattended play with the supervisor, a simple stand-in for the model, and a server restart, a network drop, a stuck page and two hours without the model every day (`--from 8.9` begins at that hour of the day), `pnpm sim quests [key...]` follows the guides, `pnpm sim clues [name...]` solves the clues of the treasure trails, or whole trails with `--trail`, `pnpm sim train [skill...]` gains five levels in each skill, and `pnpm sim play "<goal>"` lets the real model play, or without a goal lets it make its own plans. Its limits:

- Numbers for fights and luck are guesses, so it shows whether a behaviour works, not how often the character would survive.
- It reads the map with the knowledge pack's code, so it cannot find mistakes in that.
- Quests, conversations, fights with scripts of their own and spells run from the game's own scripts, but nobody has compared the result with a real server.
- It makes some things easier: there are no other players, arrows and spells hit at once, creatures do not stand in each other's way, those who patrol walk through walls, scenery that scripts add does not block, and what is kept at a death does not go by value.

It is a cleaned-up rewrite of the scripts that gave the results in M3 and M4.

- **Fake bridge:** plays back recorded snapshots and simulates simple outcomes. Skills and reflexes are tested here.
- **Fixtures:** record them from the first day of M2. Every bug found live becomes one: a recording (so far one, from Tutorial Island), a test in the simulated game, or, if the model chose badly, a situation in the decision set.
- **Decision set:** 56 situations with acceptable answers: 25 cleaned from the owner's server, 11 from the simulated game and the 20 hand-written ones from M0. Run `pnpm sim decide` whenever a prompt, tool or model changes, and track the score. It asks each situation by itself, so without what the model learnt earlier in the conversation, and one run differs from the next by a few answers. On December 25, 2026, the 30 recorded ones went from 23% to about two thirds sensible when a last line was added to every question (`closing`): it says to choose the job, not to wait for the running one, and that jobs go to the bank by themselves. Three of the lists of acceptable answers were also widened in between. Changing the descriptions of the tools instead helped much less. All 50 together: 64%, all valid, median 2.7 seconds. On December 26, three runs with the code from before M6 gave 50 to 56%, and three with M6 gave 46 to 54%: no clear difference, and both less than the day before. The same day, advice on how to play was taken out of the system prompt. That made no difference that could be measured: 58% to 60% in two runs before, 56% to 62% in three runs after. With the methods of M7 one run gave 66%, all valid, median 2.8 seconds, with `flinch` in the tool `fight` one gave 54%, with the facts about weapons one gave 56%, and with those about staves two gave 64% and 62%. On December 27, with up to 600 tokens of thinking and the account of what the goal still takes, one run gave 74%, all valid, median 9.8 seconds. On December 29, with `EARN` in place, one run of all 56 gave 68%, all valid, median 2.9 seconds; asked for 30,000 coins with a bank full of herbs, it sold spare things, and nothing that the state named as `NOT SPARE`, nine times out of nine. The same day, one run before prayers could be chosen in a fight gave 61%, and one after 63%, as did one with the facts on armour against spells, all valid, median 2.6 to 3.1 seconds. The set asks for one decision at a time and shows little of what goes wrong over several, so four goals were also played with the real model in the simulated game, for under two minutes each, with the levels and the bank of a real character. Before, the magic levels were reached by way of an empty purse and then not recognised as done, and the other three goals (crafting, smithing, coins or thieving) got nowhere. After, a staff of air was bought and magic 13 was reached and seen to be, thieving was finished, and crafting and smithing were well under way.
- **Knowledge checks:** `pnpm knowledge` builds the knowledge pack from the pinned content and checks every guide and every router link. `pnpm sim quests` plays every guide to the end, with what it asks for in the bank and at the levels it asks for; the owner's part is taken as done. With `--broken` it breaks each off a dozen times on the way. `--hand` plays the hard fights without prayers and safe spots, `--die <step>` lets the character die there, and `--part 1/5` plays a fifth of them. All but `--hand` and `--die` run in CI, which plays the parts side by side.
- **Start check:** `node apps/desktop/start-check.ts <folder>` starts a build by itself, without a server or an account, and waits for its window and its knowledge pack. It runs in CI after the build. Always run it after a change to the build or to a dependency of the app: M6 first came to `main` with an app that built well and did not start.
- **Live checks:** `pnpm live-check` on the AI's own account: log in, walk to a place nearby, open the bank, talk to somebody, log out. It needs no model, takes a few minutes, prints each result and quits, with an error if a step failed. It passed on the owner's server on December 25, 2026.

Developing against a live world is slow for rare events and high levels. If that becomes painful, a server built from the pinned commits also runs locally with Docker, which leaves the live world untouched. M8 was tried that way.

## 15. Risks

| Risk | Mitigation |
| --- | --- |
| Quest guides are the largest single piece of work | Draft with a model, check by script, fix in batches; most skills do not depend on them |
| Hidden running fails after hours, not seconds | M1 tests this first, before anything is built on it |
| Qwen repeats a failing plan | No-progress ladder, blocked objectives, failure history in the prompt |
| A server update changes the client's fields | Pins, plus a start-up check of every field used |
| Someone points the app at a public server | Address check with no override, tested in CI, and stated in the README |
| Sharing game data with the app raises rights questions | The code is MIT licensed, but game text, maps and art come from RuneScape. Before publishing, prefer building the knowledge pack on each user's machine to shipping it. |
| The run takes most of a year | All quests as the first finish line; estimates from measured rates |

## 16. Notes for the implementing agent

- Follow section 0 for every commit. The repository is public.
- Read these first: `Client.ts` (`doAction`, `addWorldOptions`, `addComponentOptions`, `tryMove`, `gameLoop`, `login`), `MiniMenuAction.ts`, `IfType.ts`, and gufo's `docs/cache.md`, `docs/server/text.md` and `docs/server/tools.md`.
- Never weaken, bypass or add an exception to the self-hosted server check in section 4.6, even for testing.
- Never modify the game server or its repository.
- Do not add admin commands, direct packets or any action a normal player could not perform.
- When something here disagrees with the source at the pinned commits, trust the source and update this file.
