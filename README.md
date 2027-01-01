# Lost City gameplay harness

A desktop app for macOS and Linux that lets a locally hosted Qwen 3.8 model play a self-hosted [Lost City](https://github.com/LostCityRS) (RuneScape, revision 289) world by itself.

> **For servers you host yourself.** Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked. There is no override.

**Status:** early development. It can finish Tutorial Island, travel the world, train skills, do 13 of the free quests and make its own plans. It is built to run unattended for days, but that has only been tried in a simulated game. The design, the milestones and how far they are is in [PLAN.md](PLAN.md).

## How it works

- The harness runs its own build of the web client, reads the game state from memory and triggers the client's own menu actions. It never uses the real mouse and does not need window focus.
- Coded skills do the playing. The model chooses what to do next.
- The model runs on your own hardware, behind an OpenAI-compatible API.

## What you need

- **Your own [Lost City](https://github.com/LostCityRS) server**, revision 289, on this computer, your home network or a VPN such as Tailscale. Every public address is refused, and there is no way around that. [game-version.json](game-version.json) has the versions of the server and its content that the app was made for.
- **A model server** with an OpenAI-compatible API. The app was built and tuned for Qwen 3.8 Flash-Next (`unsloth/Qwen3.8-Flash-Next-GGUF`, `UD-Q4_K_XL`) on gufo, which takes about 90 GB of memory there. Any other server and model that can call tools can be set as well, with an API key if it asks for one, but none has been tried in play: expect it to be slower, or to choose worse. What a server does not understand is left out.
- **macOS 13 or newer, or Linux**, with Node 24 or newer, git and pnpm (`npm install -g pnpm@12.30.1`). With Docker you need none of these three.

Then choose one of two ways: [Docker](#set-up-with-docker), which is the easiest on Linux, or [from the source](#set-up-from-the-source), which is best on a Mac.

## Set up with Docker

In this folder:

```bash
cp .env.example .env
```

Open `.env` in an editor and set your two servers and the account name. A server on this same computer is `http://host.docker.internal:8888`, because `localhost` would be the container itself. Also set `VIEW_PASSWORD`. Then build and start it, which takes some minutes the first time:

```bash
docker compose up -d --build
```

Open <http://localhost:6080> and enter that password. You see the app as it runs in the container, and click the button that creates the account, or enter the password of one that exists. Closing the browser changes nothing: the game goes on, also after a restart of the computer if Docker starts with it.

- `docker compose logs` shows what goes wrong, and the password for watching if you have set none.
- `docker compose stop` logs the character out and stops. `docker compose up -d` goes on, also after a change in `.env`.
- Whoever can watch can also play and change the settings, so only this computer can open the page. Do not change that without something safer than this password in front of it.
- Everything is kept in the volume `data`, the password of the game account **unencrypted**. `docker compose down -v` deletes it all. Creating the container anew keeps it, goals and messages included.

## Set up from the source

**1. Get the game client.** In a clone made with git:

```bash
git submodule update --init
```

A download as a zip file has no submodules, and `vendor/webclient` is empty. Run this in its place. The build asks git for the version, so a zip file of the client will not do:

```bash
rm -rf vendor/webclient
git clone https://github.com/LostCityRS/Client-TS.git vendor/webclient
git -C vendor/webclient checkout "$(node -p "require('./game-version.json').sources['LostCityRS/Client-TS']")"
```

**2. Set your servers** and the account name in `.env`. Delete a line to enter that in the app instead:

```bash
cp .env.example .env
```

**3. Install, build and start:**

```bash
pnpm install
pnpm app
```

On first start macOS asks whether Electron may find devices on your local network. Allow it, or the app cannot reach your servers. To change it later: System Settings > Privacy & Security > Local Network > Electron.

**4. Make it an app of its own,** if you like. It then needs no Node, can be moved to the Applications folder, and has the setting "Start when I log in to this computer":

```bash
pnpm package
```

The app is in `release/`. It uses the same settings and records, so quit the other one first. macOS may ask whether it may use the key in your keychain that the password is saved with: allow it. It reads `.env` from the folder with the settings (see below), or you enter the addresses in the app.

It is signed for your computer only. To give it to others, sign it with a certificate from Apple's developer program, and have Apple check it: `pnpm package --sign "Developer ID Application: …" --notarize <profile>`, with a profile made by `xcrun notarytool store-credentials`. Whoever has the app can read the name in that certificate.

**On Linux** the password is saved with the desktop's keyring, such as gnome-keyring. Without one, `pnpm app --password-store=basic` saves it unencrypted. Closing the window minimizes it, because many desktops show no tray icons.

## If something does not work

- **"vendor/webclient is not at the pinned commit"**, or an error from git during the build: get the game client again, as above.
- **It cannot reach a server:** check the address in `.env`. On a Mac, check the Local Network setting above. In Docker, do not use `localhost`.
- **"The server runs a different version of the game":** the server is not revision 289, or it has a login key of its own. Then set `LOGIN_RSAN` and `LOGIN_RSAE`, see [.env.example](.env.example).
- **The model gives no usable answers:** the Model tab shows its errors. If the server offers several models, set `MODEL_NAME`.

## Commands

```bash
pnpm app                         # build and start the app
pnpm package                     # make an app of its own in release/
pnpm check                       # types, lint and tests; no servers needed
pnpm journeys                    # the app, but it first travels between 50 random places
pnpm live-check                  # the app, but it only tries the basics on your server and quits
pnpm knowledge                   # build the knowledge pack and check every route link and quest guide
pnpm sim journeys                # random journeys in a simulated game; no servers needed
pnpm sim events                  # every random event of the game, one after another
pnpm sim soak 4 --from 8.9       # hours of unattended play, with things going wrong
pnpm sim quests                  # every quest guide, played to the end
pnpm sim quests mm --seed 1      # one of them, by the name of its file in guides/
pnpm sim quests --broken         # all, broken off a dozen times on the way
pnpm sim clues --tier easy       # every easy clue of the treasure trails, from the scroll on
pnpm sim clues --trail           # ten whole trails, up to the reward
pnpm sim train                   # five levels in each of the 19 skills
pnpm sim pace                    # some of everything that can be made, without a break in between
pnpm sim play "get 5 Mining"     # the real model plays the simulated game
pnpm sim play --seconds 600      # the same, but it makes its own plans
pnpm sim decide                  # the real model answers 55 situations, scored
pnpm bench:model                 # 20 decisions, thinking off and on
pnpm bench:model --mode clock    # what a changing system prompt costs
pnpm bench:image                 # what a screenshot costs
```

## Using it

The app connects to the servers in `.env` by itself, and always plays the account named there. On first start, click the button that creates it, or enter the password if it already exists. Anything left out of `.env` can be entered in the app instead. A server that registers unknown names at first login needs nothing else.

On first start the app gets the game content of the pinned commit from GitHub and builds its knowledge of the world from it: maps, routes, items, characters and shops. That takes less than a minute, happens once, and stays on your computer.

Closing the window hides it and the game goes on. The icon in the menu bar shows what it does and has the same controls as the window: Run, Pause, Take over and Stop safely, which goes to a bank before it logs out. Quitting the app logs out at once. Settings, records, goals and decisions (the full text for 14 days), recordings of what the character saw and did (kept for 7 days) and one screenshot a minute (kept for 14 days) are in `~/Library/Application Support/lostcity-harness/`, on Linux in `~/.config/lostcity-harness/`. Older ones are removed once a day, and the days can be changed under Settings.

In Run mode the character finishes Tutorial Island by a script, without the model. After that the model makes a plan of three to five goals by itself and works through it. In the Steer tab you can add your own goals, such as "get 15 Mining and 15 Woodcutting" or "do Cook's Assistant", change the order, or write to the model. What you write holds for a day, or until your goal that it was about is over. There you can also delete messages, and notes of the model that are wrong. Your goals come first; "Do it now" interrupts what it is doing. The Progress tab shows quests, levels, experience per hour and the time to the end. The Timeline tab shows each decision with its reason; click one for everything the model was told. Health and prayer always show above the tabs, and the Stats tab shows all levels.

**Waiting for you.** The app never trades. When a quest needs a friend, as Shield of Arrav and Hero's Quest do, the Now tab lists the step under "Waiting for you", a notification comes, and the model goes on with something else. Press Take over, do the step with a second account, and press Hand back: the app then looks whether it is done and goes on with the quest.

**Quest guides** are the files in `guides/`, one for each of the 65 quests. [Section 7.2 of the plan](PLAN.md#72-quest-guides) describes the format.

**Clue scrolls.** The app knows what every clue scroll asks. When the character has one, the model is told where it leads, and decides whether to go. It follows easy, medium and hard trails up to the reward: digging, searching, talking, keys, questions, puzzle boxes, coordinates and the wizards who guard them. Before a clue in the Wilderness or such a fight, the model is told once what a death would cost and what the reward is worth on average. One hard clue cannot be done, as it lies inside a ring of the Duel Arena. [CLUES.md](CLUES.md) has the design.

**The journey test.** `pnpm journeys` logs in, travels between 50 random places and then goes back to the goal. A goal set meanwhile is saved until then. It only picks places that can be reached for free, although it may pay the 10-coin toll to Al Kharid where that is shorter, and avoids very dangerous ways. Expect a few hours. Each result is printed in the terminal, and after a break the test goes on where it was.

**The live check.** Quit the app first, because only one can run. `pnpm live-check` then logs in, walks to a place nearby, opens the bank, talks to somebody and logs out. It prints each result and ends with an error if one failed. Run it after an update of the app or of the server.

**Left alone,** the character eats, runs from danger, deals with random events, and logs in again after a lost connection. When a goal makes no progress for 30 minutes, it rests for a day, and the model goes on with the next one in its plan. What to do after a death is also up to the model: it is told what was lost, what that is worth and how dangerous the way back is. When the model server is away for 30 minutes, the character goes to a bank and logs out until it is back. Once a day it logs out for a moment to load the game page afresh. macOS shows a notification for a death, for no progress, for a model that stays away, and when the app needs you; allow them for Electron when asked.

**The bank** is kept in order at every visit: coins, runes, arrows, potions and food, then armour and weapons for melee, ranged and magic, supplies, quest items, what clues need, and the rest. What is of no use any more, such as rotten food or what a finished quest has left behind, is dropped. Whatever may still be of use is kept.

**The unattended test,** on a Mac. Plug it in, keep a laptop's lid open, close the window, lock the screen and leave it for a little over 30 minutes. Then run `pnpm soak:report`, or `pnpm soak:report 480` after a night.

`bench:model` exits with an error if the thinking-off run misses the M0 targets in [PLAN.md](PLAN.md). Run the benchmarks one at a time while nothing else uses the model server. Results are saved in `results/`, which git ignores.

`pnpm fixture <recording> <fixture>` turns a recording into a test fixture without player names. Read the result before committing it.

## License

[MIT](LICENSE). It covers this code only, not RuneScape game data.

## Private files

`LOCAL.md` holds your own server addresses. It is ignored by git: never commit it, or any account names, passwords, game data, logs or screenshots from real play.
