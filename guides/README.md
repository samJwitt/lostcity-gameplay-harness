# Quest guides

One file for each quest, written from the game's own scripts at the pinned commit. `quest_step` carries them out. The format, with what each field means, is in [`packages/protocol/src/guides.ts`](../packages/protocol/src/guides.ts). `haunted.yaml` (locked doors, a puzzle), `squire.yaml` (much to bring) and `blackarmgang.yaml` (a step for the owner) are good examples.

## Writing one

1. Read the quest's scripts in `scripts/quests/quest_<key>`, all of them, with their `.constant`, `.varp`, `.npc`, `.loc` and `.obj` files. The scripts are right. Memories of the quest from other versions of the game are often wrong.
2. The journal is the only thing that says how far a quest is, and `when.stage` is what it says. Where several stages have the same page, tell them apart by `has`, `lacks`, `after`, `heard` or `near`. `written` and `unwritten` look at the page as it is now, `heard` at all that was ever said.
3. Write the steps in the order of the quest. The first step whose `when` holds and whose `done` does not is the next one, so a guide has to find its way back in after a death, a full bag or a lost item.
4. `items` lists what to bring and how anyone can come by it. Say it as facts, with prices, levels and places. The model chooses how to get them.
   What the game gives nobody a second time is in `once`, with how it was come by. If a step needs it and it is gone, the model hears that the quest cannot be finished.
   `spent` lists what is left over in the bag or the bank and is good for nothing once the quest is done. The harness throws it away then. Read every script that names it first: a key that opens anything, what one needs to get back to a place (such as a greegree), and what can be handed in or shown later are not `spent`. When in doubt, leave it out. `pnpm knowledge` refuses what can be worn, opens something or lets one through, is worth 1000 coins or more, is used by a script outside the quest's own folder, or is named by another guide.
5. `requires` has what the scripts ask for. `combat` is the combat level, as the game shows it, at which its fights go well.
6. What takes a second player is an `owner` step: the harness neither trades nor chats.
7. What differs from player to player, such as who the murderer is, is told apart with `heard`. A question that is a matter of taste, such as which skill a reward goes to, is left to the model with `decide`.
8. A door that only a quest opens is a wall on the map. `reach` and `cut_off` ask whether there is a way from here to a place, so a step can be meant for one side of it. That is also how a guide finds its way on after a fall. A step that depends on luck has `tries`.
9. Steps that several quests have in common are in `parts/<name>.yaml`, a plain list of steps. `{ part: <name>, when: … }` puts them into a guide, each with these conditions besides its own. The items they need are listed in every guide that uses them.
10. A fight by hand is `kill` and no more. `by` names a bow or spells for it, and `from` the tiles to stand on, where whoever is fought cannot get. A list of spells for `by` ends the step when the runes are used up, without coming out from behind `from` to fight by hand, so a later step has to fetch more. `wants` in place of `needs` has the runes, as the guide goes on without them. What the character carries and can do settles which way is taken: `requires.skilled` has the combat level and the skills for this one, next to `requires.combat` for fighting by hand. `turns` next to `cast` has other spells for whoever is hurt by another thing after the game has said so. `pray` names a prayer that is on for as long as the fight lasts, if the level for it and some points are there. Protect from Melee stops only blows, Protect from Missiles only arrows, and Protect from Magic only spells. Read the script of the enemy to see which of them ask for it. With 5 points or fewer left, the character drinks a dose of a Prayer potion, whether 1 or 4 are in it. `wants: { Prayer potion(3): 2 }` takes some along if the bank has them, in place of two meals. They are never required: `requires.skilled` is the level that goes well without them, and `risks` says from which level it does with them. `flinch` names the tiles for whoever is too strong to stand up to by hand: the character strikes, steps back there before the enemy strikes, and comes again, so that it is hardly ever hit. The enemy must not be able to follow. For whoever never leaves its tile (`moverestrict=nomove`), such as the Black Knight Titan, that is two tiles away; anybody else has to get stuck behind something on the way there. It takes long, but no food, no prayer and hardly any level.

## Safe spots

Most creatures walk straight at whoever they fight, and stop at the first thing in the way. Those that only fight side by side can be shot at from behind it.

```bash
node packages/knowledge/safe-spots.ts cache/content-<commit> <creature> [x,z,level] [range]
```

lists the tiles around a creature's home where it gets stuck in range and in sight, by the game's own rules for its steps, its size, and what stops steps but not arrows. For somebody whom a script brings, name the tile where it appears. The best tile is in range from most tiles near its home, and never reached. It is of no use against those who shoot, cast spells or breathe fire. The check of the guides goes through every `from` in the same way.

## Testing one

```bash
node packages/sim/cli.ts quests <key> --story --seed 1
```

plays it in the simulated game, from nothing but its `requires` and `items`. `--broken` breaks it off a dozen times on the way. `--die <step>` lets the character die as that step begins, and lose all that it carries. A guide with `requires.skilled` is played that way, and by hand with `--hand`; `--combat <level>` tries that level in place of the one of the guide. `--armed <step>` puts weapon and armour on as that step begins, for places where guards look out for that. `--without <item>` leaves something out of the bank, such as `"Prayer potion(3)"`. `pnpm knowledge` compares every guide with the scripts and the map. All three have to pass, for several seeds.

The simulated game runs the game's own scripts. Where it lacks a command or does something else than the real game, mend it in `packages/sim/src` to do what the real game does. Never bend it, the checks or the scripts so that a guide gets through.
