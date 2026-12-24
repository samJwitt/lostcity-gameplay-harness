# Lost City gameplay harness

A macOS desktop app that lets a locally hosted Qwen 3.8 model play a self-hosted [Lost City](https://github.com/LostCityRS) (RuneScape, revision 289) world by itself.

> **For servers you host yourself.** Connecting to RuneScape, Old School RuneScape or any public server is prohibited and blocked. There is no override.

**Status:** early development. The design and milestones are in [PLAN.md](PLAN.md).

## How it works

- The harness runs its own build of the web client, reads the game state from memory and triggers the client's own menu actions. It never uses the real mouse and does not need window focus.
- Coded skills do the playing. The model chooses what to do next.
- The model runs on your own hardware, behind an OpenAI-compatible API.

## Private files

`LOCAL.md` holds your own server addresses. It is ignored by git: never commit it, or any account names, passwords, game data, logs or screenshots from real play.
