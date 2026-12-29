# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

An Electron app for macOS and Linux, also in Docker, that lets a locally hosted Qwen model play a self-hosted Lost City (RuneScape revision 289) world by itself, unattended. [PLAN.md](PLAN.md) is the authoritative design document: section 0 has the workflow and current state, section 13 the milestones. When the plan and the pinned sources disagree, trust the sources and update the plan.

## Before starting

- Read `LOCAL.md` if it exists (git-ignored: the owner's server addresses and machine details). It is only in the main checkout, not in worktrees.
- The owner often has the app running for hours. Check before building or starting anything, never stop or restart it, and never write to `apps/desktop/dist` in the checkout it runs from. Build elsewhere with `node build.ts <folder>` in `apps/desktop`.
- Commit and push straight to `main`, without pull requests, until the owner asks for them again. Run `pnpm check` before each push.
- The owner decides when a milestone is complete. M0 to M7 are; do not list their leftover tests as open.

## Commands

Needs Node 24 or newer (CI uses 24) and pnpm. Without a global pnpm, use `npx -y pnpm@12.30.1` in its place.

```bash
git submodule update --init      # vendor/webclient; needed for building the app, not for pnpm check
pnpm install
pnpm check                       # typecheck, lint (ESLint and Prettier), tests; no servers needed
pnpm format
pnpm vitest run packages/core/test/goal.test.ts                 # one file
pnpm vitest run packages/core/test/goal.test.ts -t "test name"  # one test
pnpm app                         # build and start the app
pnpm package --out <folder>      # the signed app; release/ by default
docker build -t harness . && bash docker/check.sh harness   # the image, and whether it works
pnpm knowledge                   # build the knowledge pack, check every route link and quest guide (minutes)
pnpm sim quests <key> --seed 1   # play one guide in the simulated game; key = file name in guides/
pnpm sim quests --part 1/5       # a fifth of all guides, as CI does; also with --broken
pnpm sim clues [name] --tier easy   # solve clue scrolls; --trail plays ten whole trails
pnpm sim train --seed 9 --xp-rate 1 --seconds 900
pnpm sim pace                    # makes some of everything; fails if it stands about in between
pnpm sim decide                  # score the real model on recorded situations; needs MODEL_BASE_URL in .env
```

- All `pnpm sim` commands and their options are at the top of `packages/sim/cli.ts`. `--seconds` is the real time after which `journeys`, `soak`, `train` and `play` stop, 55 by default; `quests` ignores it. `--trace` prints every action, `--story` how each go at a quest ended.
- The simulator downloads the pinned game content from GitHub into `cache/` once, and rebuilds its knowledge pack there whenever a file in `packages/knowledge/src` is newer. Another checkout's copy can be used with `--content <folder>` (`pnpm knowledge <folder>` takes one too).
- After changing the build or a dependency of the app, also run `node apps/desktop/start-check.ts <folder>` on a build: it may bundle well and still not start. It also takes the program inside a packaged app.
- CI runs `pnpm check`, `pnpm knowledge`, the build and start check, the packaged macOS app, the Docker image, all quest guides (plain and `--broken`), all clue scrolls (alone and as `--trail`), `sim train` and `sim pace`.

What to run for a change: a skill or reflex, the `sim` command that exercises it; a guide, `pnpm knowledge` plus `sim quests <key>` plain and with `--broken` on several seeds (see [guides/README.md](guides/README.md)); a prompt, tool or model setting, `pnpm sim decide` and watch the score.

## Architecture

pnpm workspace. TypeScript runs directly in Node by type stripping: imports carry the `.ts` extension, only erasable syntax is allowed (no enums or parameter properties), and packages export their `src/index.ts`. esbuild is only used for the desktop app.

```
protocol   shared types, Zod tool schemas, guide format, combat formulas
bridge     runs inside the game page: reads client memory, performs actions, makes no decisions
model      ModelProvider and its adapter for OpenAI-compatible servers, gufo first; benchmarks
knowledge  turns the game's content into a SQLite pack; Atlas queries it, Router finds ways
core       skills, reflexes, operator, strategist, supervisor, proxy, store; never imports Electron
sim        a simulated game on the real map, which implements the same bridge
desktop    Electron main process, preload and React UI; wires it all together in src/main/game.ts
```

**Two interfaces hold it together**, both in `packages/protocol/src`:

- `GameBridge` (`bridge.ts`) is the only access to the game: snapshots in, actions by entity ID out. It is implemented by the real page, by `Game` in `packages/sim` and by the fake in `packages/core/test/fake-bridge.ts`.
- `World` (`world.ts`) is everything known about the game world, implemented by `Atlas`. `core` does not depend on the `knowledge` package; it gets a `World`, or null while the pack is still being built. Some tables are also pushed into module-level state in `core` with `learnResources`, `learnRecipes`, `learnHunters` and `learnHits`, so whatever opens an `Atlas` must call them.

**Layers of control**, where the faster ones win:

1. `Supervisor` keeps the character logged in; `Pilot` plays Tutorial Island by script and then hands over to the operator.
2. `Strategist` (model, minutes) orders goals and writes steps for them. The planner beside it does the arithmetic.
3. `Operator` (model, seconds) picks the next skill through a fixed tool list, ahead of time where it can. `operator/describe.ts` has its system prompt and builds the state it sees.
4. Skills (`skills/runner.ts` has the registry) run for seconds to minutes without the model and end with `done`, `blocked`, `interrupted` or `stuck` and a reason that the model reads.
5. Reflexes run as the `Player`'s guard at every tick and can interrupt any skill: eating, fleeing, random events.

`Player` wraps the bridge: it sends an action, watches what comes of it, asks again when the game was not listening, and applies `guardrails.ts`. Skills act through it, never on the bridge directly.

**Quests** are data: one YAML file each in `guides/`, in the format of `packages/protocol/src/guides.ts`, carried out by the `quest_step` skill and `core/src/quests/`. The client is not told a quest's stage, so it is worked out by comparing the journal's text with what the game's own journal script gives for each stage.

**The knowledge pack** comes from the Content repository at the commit in `game-version.json`, partly by interpreting the game's own `.rs2` scripts. Raise `SCHEMA` in `packages/knowledge/src/build.ts` whenever an existing database has to be built again, or the app goes on using the old one.

**The game client** in `vendor/webclient` is an unmodified submodule at a pinned commit. Never change it. Its private fields are read only through `packages/bridge/src/client-access.ts`, and it must not be minified, because the harness needs its property names.

## Rules

- **The model decides, the harness supplies facts.** Never put a gameplay choice (what to train, buy, sell or go back for) into code. When a skill lacks something, end it and tell the model the options, prices, times and whether it can already afford them. The system prompt says what things mean, not how to play. Needless steps count as failures, even if the goal is reached.
- **Keep it general.** Methods, recipes, shops and places come from the knowledge pack, not from code for one item or one quest.
- **Never weaken the self-hosted-only check** (`packages/core/src/server-address.ts`, PLAN.md section 4.6), and add no setting, flag or debug build that gets around it. The proxy is the only code that connects to a game server.
- No trading, public chat, admin commands or raw packets: nothing that an ordinary player could not do. Never modify the game server.
- **The model server's prompt cache depends on an unchanging prefix.** Conversations are only appended to, changing data never goes into the system prompt, and any change to a tool's name, description or order has a cost. Strict schemas need every property, so optional ones are nullable.
- **Never bend the simulator, the checks or the game's scripts so that a guide passes.** Where the simulator differs from the real game, fix it in `packages/sim/src` to do what the real game does.
- Bugs found in live play become a test: a simulated game test, a recorded fixture, or, for a bad choice by the model, a situation in `fixtures/decisions/`.
- **The repository is public.** Beyond what `.gitignore` covers, never commit account or player names, chat text, server addresses, or game data copied from Content. `pnpm fixture <recording> <fixture>` cleans recordings; read the result before committing it.

Records of real play (database, recordings, screenshots) are in `~/Library/Application Support/lostcity-harness/` and may be read for debugging.
