# Lost City gameplay harness

A macOS desktop app that lets a locally hosted Qwen 3.8 model play a self-hosted [Lost City](https://github.com/LostCityRS) (RuneScape, revision 289) world by itself.

> **For servers you host yourself.** Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked. There is no override.

**Status:** early development. The design and milestones are in [PLAN.md](PLAN.md).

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
cp .env.example .env             # then set the address of your model server
pnpm bench:model                 # 20 decisions, thinking off and on
pnpm bench:model --mode clock    # what a changing system prompt costs
pnpm bench:image                 # what a screenshot costs
```

On first start, enter your server's address, then your model server's (optional), then let the app create an account for the AI or enter one you made. A server that registers unknown names at first login needs nothing else.

Closing the window hides it and the game goes on; quit the app to log out. Settings, records and one screenshot a minute (kept for 14 days) are in `~/Library/Application Support/lostcity-harness/`.

**The 8-hour test.** Plug the Mac in, keep a laptop's lid open, close the window, lock the screen and leave it. Then run `pnpm soak:report`.

`bench:model` exits with an error if the thinking-off run misses the M0 targets in [PLAN.md](PLAN.md). Run the benchmarks one at a time while nothing else uses the model server. Results are saved in `results/`, which git ignores.

## License

[MIT](LICENSE). It covers this code only, not RuneScape game data.

## Private files

`LOCAL.md` holds your own server addresses. It is ignored by git: never commit it, or any account names, passwords, game data, logs or screenshots from real play.
