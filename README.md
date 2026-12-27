# Lost City gameplay harness

A macOS desktop app that lets a locally hosted Qwen 3.8 model play a self-hosted [Lost City](https://github.com/LostCityRS) (RuneScape, revision 289) world by itself.

> **For servers you host yourself.** Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked. There is no override.

**Status:** early development. It can finish Tutorial Island, travel the world, train skills, do 13 of the free quests and make its own plans. It is built to run unattended for days, but that has only been tried in a simulated game. The design, the milestones and how far they are is in [PLAN.md](PLAN.md).

## How it works

- The harness runs its own build of the web client, reads the game state from memory and triggers the client's own menu actions. It never uses the real mouse and does not need window focus.
- Coded skills do the playing. The model chooses what to do next.
- The model runs on your own hardware, behind an OpenAI-compatible API.

## Development

Needs Node 24 or newer and pnpm.

```bash
git submodule update --init      # the game client, at its pinned commit
pnpm install
pnpm app                         # build and start the app
pnpm check                       # types, lint and tests; no servers needed
cp .env.example .env             # then set your addresses and the account name
pnpm journeys                    # the app, but it first travels between 50 random places
pnpm live-check                  # the app, but it only tries the basics on your server and quits
pnpm knowledge                   # build the knowledge pack and check every route link and quest guide
pnpm sim journeys                # random journeys in a simulated game; no servers needed
pnpm sim events                  # every random event of the game, one after another
pnpm sim soak 4 --from 8.9       # hours of unattended play, with things going wrong
pnpm sim quests                  # every quest guide, played to the end
pnpm sim quests mm --seed 1      # one of them, by the name of its file in guides/
pnpm sim quests --broken         # all, broken off a dozen times on the way
pnpm sim train                   # five levels in each of the 19 skills
pnpm sim play "get 5 Mining"     # the real model plays the simulated game
pnpm sim play --seconds 600      # the same, but it makes its own plans
pnpm sim decide                  # the real model answers 50 situations, scored
pnpm bench:model                 # 20 decisions, thinking off and on
pnpm bench:model --mode clock    # what a changing system prompt costs
pnpm bench:image                 # what a screenshot costs
```

The app connects to the servers in `.env` by itself, and always plays the account named there. On first start, click the button that creates it, or enter the password if it already exists. Anything left out of `.env` can be entered in the app instead. A server that registers unknown names at first login needs nothing else.

On first start macOS asks whether Electron may find devices on your local network. Allow it, or the app cannot reach your servers. To change it later: System Settings > Privacy & Security > Local Network > Electron.

On first start the app also gets the game content of the pinned commit from GitHub and builds its knowledge of the world from it: maps, routes, items, characters and shops. That takes less than a minute, happens once, and stays on your computer.

Closing the window hides it and the game goes on. The icon in the menu bar shows what it does and has the same controls as the window: Run, Pause, Take over and Stop safely, which goes to a bank before it logs out. Quitting the app logs out at once. Settings, records, goals and decisions (the full text for 14 days), recordings of what the character saw and did (kept for 7 days) and one screenshot a minute (kept for 14 days) are in `~/Library/Application Support/lostcity-harness/`.

In Run mode the character finishes Tutorial Island by a script, without the model. After that the model makes a plan of three to five goals by itself and works through it. In the Steer tab you can add your own goals, such as "get 15 Mining and 15 Woodcutting" or "do Cook's Assistant", change the order, or write to the model. Your goals come first; "Do it now" interrupts what it is doing. The Progress tab shows quests, levels, experience per hour and the time to the end. The Timeline tab shows each decision with its reason; click one for everything the model was told. Health and prayer always show above the tabs, and the Stats tab shows all levels.

**Waiting for you.** The app never trades. When a quest needs a friend, as Shield of Arrav and Hero's Quest do, the Now tab lists the step under "Waiting for you", a notification comes, and the model goes on with something else. Press Take over, do the step with a second account, and press Hand back: the app then looks whether it is done and goes on with the quest.

**Quest guides** are the files in `guides/`, one for each of the 65 quests. [Section 7.2 of the plan](PLAN.md#72-quest-guides) describes the format.

**The journey test.** `pnpm journeys` logs in, travels between 50 random places and then goes back to the goal. A goal set meanwhile is saved until then. It only picks places that can be reached for free, although it may pay the 10-coin toll to Al Kharid where that is shorter, and avoids very dangerous ways. Expect a few hours. Each result is printed in the terminal, and after a break the test goes on where it was.

**The live check.** Quit the app first, because only one can run. `pnpm live-check` then logs in, walks to a place nearby, opens the bank, talks to somebody and logs out. It prints each result and ends with an error if one failed. Run it after an update of the app or of the server.

**Left alone,** the character eats, runs from danger, deals with random events, and logs in again after a lost connection. When a goal makes no progress for 30 minutes, it rests for a day, and the model goes on with the next one in its plan. What to do after a death is also up to the model: it is told what was lost, what that is worth and how dangerous the way back is. When the model server is away for 30 minutes, the character goes to a bank and logs out until it is back. Once a day it logs out for a moment to load the game page afresh. macOS shows a notification for a death, for no progress, for a model that stays away, and when the app needs you; allow them for Electron when asked.

**The unattended test.** Plug the Mac in, keep a laptop's lid open, close the window, lock the screen and leave it for a little over 30 minutes. Then run `pnpm soak:report`, or `pnpm soak:report 480` after a night.

`bench:model` exits with an error if the thinking-off run misses the M0 targets in [PLAN.md](PLAN.md). Run the benchmarks one at a time while nothing else uses the model server. Results are saved in `results/`, which git ignores.

`pnpm fixture <recording> <fixture>` turns a recording into a test fixture without player names. Read the result before committing it.

## License

[MIT](LICENSE). It covers this code only, not RuneScape game data.

## Private files

`LOCAL.md` holds your own server addresses. It is ignored by git: never commit it, or any account names, passwords, game data, logs or screenshots from real play.
