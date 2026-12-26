# Quest guides

One file for each quest, written from the game's own scripts at the pinned commit. `quest_step` carries them out. The format, with what each field means, is in [`packages/protocol/src/guides.ts`](../packages/protocol/src/guides.ts). `haunted.yaml` (locked doors, a puzzle), `squire.yaml` (much to bring) and `blackarmgang.yaml` (a step for the owner) are good examples.

## Writing one

1. Read the quest's scripts in `scripts/quests/quest_<key>`, all of them, with their `.constant`, `.varp`, `.npc`, `.loc` and `.obj` files. The scripts are right. Memories of the quest from other versions of the game are often wrong.
2. The journal is the only thing that says how far a quest is, and `when.stage` is what it says. Where several stages have the same page, tell them apart by `has`, `lacks`, `after`, `heard` or `near`. `written` and `unwritten` look at the page as it is now, `heard` at all that was ever said.
3. Write the steps in the order of the quest. The first step whose `when` holds and whose `done` does not is the next one, so a guide has to find its way back in after a death, a full bag or a lost item.
4. `items` lists what to bring and how anyone can come by it. Say it as facts, with prices, levels and places. The model chooses how to get them.
5. `requires` has what the scripts ask for. `combat` is the level at which its fights go well.
6. What takes a second player is an `owner` step: the harness neither trades nor chats.
7. What differs from player to player, such as who the murderer is, is told apart with `heard`.
8. A door that only a quest opens is a wall on the map. `reach` and `cut_off` ask whether there is a way from here to a place, so a step can be meant for one side of it. That is also how a guide finds its way on after a fall. A step that depends on luck has `tries`.
9. Steps that several quests have in common are in `parts/<name>.yaml`, a plain list of steps. `{ part: <name>, when: … }` puts them into a guide, each with these conditions besides its own. The items they need are listed in every guide that uses them.

## Testing one

```bash
node packages/sim/cli.ts quests <key> --story --seed 1
```

plays it in the simulated game, from nothing but its `requires` and `items`. `--broken` breaks it off a dozen times on the way. `--die <step>` lets the character die as that step begins, and lose all that it carries. `pnpm knowledge` compares every guide with the scripts and the map. All three have to pass, for several seeds.

The simulated game runs the game's own scripts. Where it lacks a command or does something else than the real game, mend it in `packages/sim/src` to do what the real game does. Never bend it, the checks or the scripts so that a guide gets through.
