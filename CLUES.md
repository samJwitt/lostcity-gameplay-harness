# Clue scrolls: design and build plan

How the harness does Treasure Trails, and in what order that was built. It belongs to [PLAN.md](PLAN.md), whose rules hold here too. It is a file of its own because the work goes over several sessions: each part below can be begun from this file, without reading the game's scripts again.

Paths that begin with `scripts/` are in the pinned Content repository, which the simulator keeps in `cache/content-<commit>/`. Numbers here were counted there, at the commit in `game-version.json`, on December 28, 2026.

## State

| Part | What it brings                                                       | State    |
| ---- | -------------------------------------------------------------------- | -------- |
| 1    | This design                                                          | **Done** |
| 2    | [Clues in the knowledge pack](#part-2-the-knowledge-pack)            | **Done** |
| 3    | [Easy clues, from the scroll to the reward](#part-3-easy-clues)      | **Done** |
| 4    | [Medium clues: keys, challenges, coordinates](#part-4-medium-clues)  | **Done** |
| 5    | [Hard clues: puzzles, guardians, the Wilderness](#part-5-hard-clues) | **Done** |

All five are built. Every clue in play is solved in the simulated game but one, which leads into a ring of the Duel Arena and ends the skill with that reason. What each part found out is under its heading.

## How clue scrolls work in this version

All of it is in `scripts/minigames/game_trail/`, unless another place is named.

**One trail.** A creature leaves a clue scroll. Each solved clue is replaced by a random one of the same tier, or by the reward. A trail has at most 4, 5 or 6 clues (easy, medium, hard). Once two or fewer are left to that, each solved clue has an even chance of being the last. The reward has 2 to 4, 3 to 5 or 4 to 6 rolls, shows itself in the window `trail_reward`, and says "Well done you've completed the Treasure Trail!". The items go straight to the bag, so as many slots should be free as there can be rolls.

**Only one at a time.** No clue drops, and none can be picked up, while a clue or its casket is in the bag or in the bank (`trail_hasclue_all`). A scroll that is left in the bank therefore costs every later one.

**Who leaves them.** `~trail_easycluedrop(128, …)` and the like stand in 31 scripts of drops. The first number is the chance: 1 in 128 for 85 of the 89 kinds of creatures, 1 in 64 for two, and 1 in 129 and 1 in 138 for one each.

**Telling them apart.** Every scroll is called "Clue scroll", whatever it asks. Only the number of the item says which it is.

**The clues in play** are those in `configs/trail_<tier>.enum`. Two more have a configuration but are never handed out (`trail_clue_medium_map002`, `trail_clue_hard_sextant026`).

| Kind        | Easy   | Medium | Hard   | What it takes                                                                    |
| ----------- | ------ | ------ | ------ | -------------------------------------------------------------------------------- |
| Dig         | 6      | 4      | 10     | A Spade. Maps and some riddles.                                                  |
| Coordinates | none   | 20     | 31     | A Spade, Sextant, Watch and Chart. All but one of the hard ones have a guardian. |
| Search      | 46     | 5      | 10     | Open or search one certain crate, chest, drawer or bookcase.                     |
| Locked      | none   | 7      | none   | A key that a certain creature leaves.                                            |
| Talk        | 14     | 14     | 4      | Talk to somebody.                                                                |
| Challenge   | none   | 6      | none   | Talk, then answer a question with a number.                                      |
| Puzzle box  | none   | none   | 9      | Talk, solve a sliding puzzle, talk again.                                        |
| **All**     | **66** | **56** | **64** |                                                                                  |

18 of the hard ones are in the Wilderness: 15 by coordinates, 2 to dig, 1 to search. For `medium_riddle001` only the key comes from there: `isWild` counts it too.

**The settings of the item** (`configs/trail_*.obj`) say most of it: `trail_desc` (what the scroll says), `trail_coord` (the tile), `trail_casket` (what digging gives: this is a dig), `trail_loc` (search what stands on the tile), `trail_sextant` and `trail_guardian`. The rest is in scripts:

- **Dig:** `[opheld1,spade]` in `scripts/general_use/scripts/spade.rs2`. Works on the tile or one next to it, and gives a casket, which is then opened. A coordinate clue does nothing without all three instruments in the bag.
- **Search:** always solves the _first_ clue in the bag. Closed drawers are opened first and then searched. A closed chest gives the clue as it is opened, one that is open as it is searched.
- **Three are written into the script of the scenery** instead of having `trail_loc`: `easy_vague003` (`general_use/scripts/drawers.rs2`), `hard_riddle022` (`general_use/scripts/bookcases.rs2`) and `hard_map001` (`quests/quest_fluffs/scripts/quest_fluffs.rs2`).
- **Locked:** `medium_riddle001` to `005`, `007` and `008`. Which creature leaves which key is in `trail_checkmediumdrop` (`scripts/medium/trail_clue_medium.rs2`), by type, by category or by name. The key only drops while its clue is in the bag and there is no such key yet. The places are in `drawers.rs2` and `chests.rs2`. The key is used up.
- **Talk:** no setting says whom. Follow every `[opnpc1,…]` script to `~progress_clue_<tier>(<clue>, …)`. This finds somebody for all 46 that are solved by talking. One is found by a category (`_sailor`), of which only one person will do. One of the glider pilots will do only at one of the places where they stand (`hard_riddle021`).
- **Challenge:** `medium_anagram001`, `002`, `003`, `006`, `007`, `008`. The first talk gives a "Challenge scroll", the second asks for a number. The answer is the scroll's setting `trail_challenge_answer`.
- **Puzzle box:** `hard_riddle014`, `016` to `021`, `025`, `026`. A window of 5 by 5 with 24 pieces named "Sliding piece", in one of three pictures. **The window stays open when the puzzle is solved.**
- **Guardian:** the first dig calls a Zamorak Wizard (level 65) or a Saradomin Wizard (level 108), and gives no casket. Once he is dead, dig again. He is gone if the character gets more than 17 tiles away, and the next dig calls him anew. Both fight with spells as soon as they are kept at a distance. The Saradomin Wizard also poisons with nearly every blow of his dagger, badly enough to kill by itself.

**The three instruments** come from a round that starts with a coordinate clue in the bag: the Observatory professor (the choice about Treasure Trails), Murphy at Port Khazard (Sextant), Brother Kojo at the Clock Tower (Watch), and the professor again (Chart). They are kept for good, and whoever gave one gives it again if it is lost. The professor only talks about this before the Observatory Quest is begun or after it is complete, and all of them only while such a clue is in the bag. How far the round is, the client is not told.

**What can be reached.** `pnpm knowledge` tries every place from Lumbridge with the pack's router. A new character with coins gets to most of them, and somebody with all quests, all levels and what is sold for such ways, as a Shantay pass, to all but one. These ways are only for clues, or nearly so:

| Clue                            | Where                           | The way there                                                                                                                                                                                    |
| ------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hard_sextant017`, `018`, `019` | 2775,2891; 2838,2914; 2950,2902 | The Kharazi Jungle: through the thicket with an axe and a machete, once the Legends Quest is done. Before that it also takes the Radimus notes, which only the guide `legends` deals with.       |
| `hard_sextant020`               | 2961,3024                       | The shipyard on Karamja. The worker at the gate asks for a password after The Grand Tree, and the link has the answers. While Monkey Madness is at its start, he wants a seal instead.           |
| `hard_sextant024`               | 2542,3031                       | Gu'Tanoth: over the battlement and the chasm, once Watchtower is done.                                                                                                                           |
| `hard_riddle011`                | 3161,9905                       | The sewers of Varrock, behind the web at 3210,9898. Any blade that slashes, or a knife, cuts it, at the second try on average.                                                                   |
| `hard_sextant028`               | 3374,3250                       | **None: inside a ring of the Duel Arena**, which only two players in a duel get into. The harness leaves other players alone, so this one cannot be done. `Clue.never` says so, with the reason. |

## How it is built

**The model decides whether to do a clue, the harness knows how.** A scroll's riddle is not given to the model to solve: the answer is a fact, like the way to a town. What the model weighs is time, danger, what is missing and what there is to gain.

### Which clue it is

`packages/protocol/src/namesakes.ts` already gives items of the same name names of their own, in the bridge, the pack and the simulator alike. Clue scrolls get theirs by a rule instead of a table: `Clue scroll (<number>)`, both in `callItem` and where `knowledge/src/content.ts` renames items. The snapshot needs no new field, and the bank's list tells clues apart as well.

- The pieces of the three puzzles become `Sliding piece (1)` to `(24)`, as the buttons of Monkey Madness are already.
- Caskets, challenge scrolls and puzzle boxes stay as they are: nothing needs to know which one it is.
- `loot` with "Clue scroll" takes every one of them, and `lookup` has one entry for all, not 188. A meal gives way to one in a full bag, as its price says nothing of what it is worth.

### In the pack

`packages/knowledge/src/clues.ts` works out every clue in play from the content. It runs the scripts of whoever and whatever might solve a clue, with the scroll in the bag, and sees which of them hands out the next one. What a script asks for on the way is put in the bag too, and becomes a need of the step. `World.clues` has them by the name of the scroll:

```ts
interface Clue {
  item: string; // Clue scroll (2677)
  key: string; // what the scripts call it
  tier: 'easy' | 'medium' | 'hard';
  kind: 'dig' | 'coordinates' | 'search' | 'locked' | 'talk' | 'challenge' | 'puzzle';
  text: string; // what the scroll says, without marks for colour
  steps: GuideStep[]; // how it is solved
  at: Spot | null; // where, or null if it depends on who is found
  isWild: boolean; // some step of it is in the Wilderness
  // Who comes when somebody digs there, how he strikes, and whether that poisons.
  guardian: { name: string; level: number; strikes: string[]; poisons: boolean } | null;
  never: string | null; // why nobody can do it, whatever they have and know
  silent: Record<string, string>; // who hands out nothing while which quest is under way
}
```

The steps have the format of quest guides, so that `perform` carries them out and `pnpm knowledge` checks them with the code for guides. **No clue is written down in the repository:** neither its text nor its answer, as that is game data. What a script says in a way of its own (the three odd searches, the keys) is read from that script, not copied into a table.

### The skill

One tool, `clue`, with only `food` (nullable, as in `quest_step`). There is never more than one clue, so it need not be named. One call goes on until the reward, over all clues of the trail:

1. Find the clue or casket in the bag, or else in the bank. Open a casket.
2. Look the clue up, fetch what its steps take, and do them.
3. The clue is solved when the scroll is gone, or another one is there. Go on with that. The next clue is drawn from all of its tier, so once in about 60 times it is the same one again: what the game says has to count as well.
4. Before the last clues, make room for the reward. End when it is there, and say what it was.

It ends early, with what there is to know, if:

- something is missing: who sells a Spade, that the instruments are not there yet, which quest or item the way takes;
- the clue is in the Wilderness, or has a guardian: once as a warning, with how deep, or his level and how he strikes, what a death costs, whether there is anything to eat, and what the reward is worth. Asking again means yes, as with every `NOT STARTED YET`;
- a quest that is under way keeps those silent who hand out the instruments;
- it cannot be done at all.

A step of a clue needs what a step of a quest needs: fetching, food, room, gear, the leave to enter the Wilderness for that step only. Quests and clues share that part, `carryOut` in `core/src/skills/step.ts`; the journal is only for quests. What is known of a clue is in `core/src/clues.ts`, the skill in `core/src/skills/clue.ts`.

### What the model is told

- A `CLUE` line in the state while there is one: tier, what kind, where, how far, what is missing, the danger, and what the reward of such a trail is worth on average. If it lies in the bank, also that no other drops meanwhile. No line without a clue, so nothing changes for everybody else.
- `FIGHT` names clue scrolls among what a creature leaves, under "seldom", since part 2. It leaves out the share, as `describeLeaving` does with all that is below 1 in 10; `lookup` says it.
- One sentence on the `CLUE` line in the system prompt. The tool explains itself in its description, at the end of the list: with a second sentence on it in the prompt, the model scored lower. Over the 52 older situations, asked twice, 58 of 104 answers were sensible before part 3, 52 with that sentence and 62 without it and with a shorter one on `CLUE`, though a few of these answers differ from run to run. Neither text needed a change when parts 4 and 5 let more kinds through.

### In the simulator

The clue scripts run as they are. Since part 3 the keys drop, a clue in the bank counts, and the reward goes through its own store into the bag, as notes and onto the ground where the real game does that. Sailors who are otherwise only a way across the sea talk by their own script while a clue scroll is carried.

`pnpm sim clues [name...]` plays every clue, or these, each from the scroll in the bag until it is solved, with what it takes in the bank. It takes `--tier` and `--part 1/5`, and `--trail` plays whole trails up to the reward.

## The parts

### Part 2: the knowledge pack

- The names by number, in `namesakes.ts` and `content.ts`.
- `clues.ts`, its table, and `World.clues`: also in the fakes in `core/test` and `knowledge/test`.
- Clue scrolls in `leavings()`, with the share from the call.
- `pnpm knowledge` checks that every clue in play has steps, that whom and what they name is there, and that there is a way for somebody with all quests. What has no way is listed by name with a reason, and the check fails if that list is not exactly right.

**Done:** all 186 clues have a kind and steps, the counts are those of the table above, and the list had nine, of which part 4 opened two. What the next parts should know of the steps:

- They leave a casket shut. The skill opens it.
- A closed chest gives the clue as it is opened, and an open one as it is searched, so both parts of that step are `maybe`. Look for the end of the clue after each part, or the second is done for the next clue, in vain.
- A step has no `done` unless it fetches something. The end of the scroll is the end of the step.
- The guardian is a step of its own, `when` he is seen. It is before the step that digs, and so comes first once he is there.
- A step says no place where somebody lives in several places and anyone of that name will do.

### Part 3: easy clues

- The step taken out of `follow`, as its own commit.
- The skill, the tool, the `CLUE` line and the prompt, all with their final wording.
- Dig, search and talk, caskets, the reward, and what goes wrong: a full bag, no spade, the clue in the bank, a death with the clue in the bag.
- The simulator's store for the reward and the count in the bank; `pnpm sim clues`.
- Three situations in `fixtures/decisions/`: a clue just picked up, one that lies in the bank while fighting, one that is not worth the way now.

**Done:** all 66 easy clues are solved on three seeds, ten whole trails end with a reward in the bag, and so do the medium and hard clues of the same three kinds outside the Wilderness, but for the one behind the web in the sewers of Varrock, which is left to part 5. What is good to know:

- **How the skill knows that a clue is solved:** the scroll is gone, or the game says "another clue" or "next clue", or the reward is shown. The reward only comes into the bag once its window is closed.
- **`maybe` parts become steps of their own** (`guideOfClue`), each only before the next one is done, so that the end of the clue is seen between them.
- **What is missing is said without walking** if the bank is known. Otherwise the skill goes to the bank first. One visit fetches the scroll, what the clue takes and room for the reward.
- **Where nobody gets with weapons and armour,** as on Entrana, they go into the bank for that clue and are fetched back for the next. That goes for somebody too who needs a blade to get to the bank, as behind the webs in the sewers of Varrock. After the last one they stay there, and the skill says so.
- **Something right behind a wall:** if the game says that it cannot be reached, `perform.ts` tries the other sides of it. Quests have that too.
- **`pnpm sim clues` begins with the scroll in the bag.** A creature's own script decides what it leaves, clue scrolls too, but so seldom that no run waits for one.

### Part 4: medium clues

- Locked: kill until the key drops, then open. The simulator lets the keys drop.
- Challenge: the answer goes into the prompt for a number.
- The instruments as steps of their own, done when a coordinate clue is there and one is missing. As the client is not told how far the round is, each talk is tried in order, and what is said tells the rest. If the Observatory Quest is under way, the skill ends and says so.
- The ways to Crandor and to the island at Baxtorian Falls. If the router can learn them as links, everybody gains; otherwise they are steps of the clue, taken from the guides.

**Done:** all 56 medium clues are solved on four seeds, two of which begin without the instruments, and ten whole medium trails end with a reward. What is good to know:

- **The round for the instruments is worked out from the scripts** (`round` in `knowledge/src/clues.ts`): it runs the talks of everybody whose script hands one out, with every answer to every question, and keeps what gets further. So no name and no answer stands in the code. The steps `round_1` to `round_4` come before the digging. Each is done when its instrument is there, and the first, which gives nothing, when it was gone through. `Clue.silent` says which quest keeps whom from speaking.
- **A round that was broken off goes on where it was.** Whom the character has talked to for this clue is kept in `player.trail`, so a fight on the way does not begin it anew. If that is lost, as at a restart, the talks are tried in order again, which does no harm.
- **The bank is looked at first.** What a clue's own steps would bring is taken from the bank if it is there, and `CLUE` only names those who have it if it is not.
- **Nobody goes for instruments or a key in vain:** if the way to the clue's own place takes a quest or a level, or none is known, the skill says so before the round. What the way takes is also in the `CLUE` line.
- **Danger is what lies ahead** (`perilOf`): the key for `medium_riddle001` comes from the Wilderness, the chest is elsewhere. So there is one warning (`AT_STAKE` says what a death costs), and none any more once the key is there.
- **Both ways are links of the router** (`baxtorianFalls` and `crandorWall` in `knowledge/src/passages.ts`). A raft led to the island already. From there a rope leads on, or the current back to the shore. Crandor is reached through the wall under it after Dragon Slayer, and left by it at any time.
- **A step fetches what its way takes** (`takeFare` in `skills/step.ts`): coins as before, and now a rope or a pass too, if the bank has it. It then counts as kept (`memory.fare`), or making room for the reward would put it back.
- **In the simulator,** settings that are yes or no now are true or false for the scripts. Before, nobody there knew a coordinate clue when they saw one. `pnpm sim clues` plays the seeds 1, 4, 7 and so on without the instruments.

### Part 5: hard clues

- Puzzle boxes: `slide` in `core/src/quests/perform.ts` counts the closing of the window as success, and says "The tiles do not move." when there is nothing left to move. Here the window stays open, so it has to see that the puzzle is solved, and close it. `solveSliding` takes any width.
- Guardians: dig, fight with food and prayers, dig again, all without going more than 17 tiles away. If the character has to flee, it says so, and whether to come back is the model's choice.
- The Wilderness: the warning with its level, and only what is needed in the bag, because of what a death there costs.
- The Kharazi Jungle, Gu'Tanoth, the shipyard on Karamja and the web in the sewers of Varrock.
- What a trail of each tier brings on average, from the scripts of the rewards, so that the model can weigh it.

**Done:** all hard clues but the one in the Duel Arena are solved on three seeds, one of which begins without the instruments, and whole hard trails end with a reward in the bag, unless they come to that one, as 3 of 30 did. `pnpm sim clues` runs in CI in five parts, with and without `--trail`. What is good to know:

- **A solved puzzle box looks no different.** `slide` in `core/src/quests/perform.ts` is done when no click is left. It then waits a moment for the window to close, as that of Monkey Madness does, and closes it itself if it stays. The picture beside the puzzle has the same pieces, which have no menu, so only pieces with one count.
- **The guardian is a step only once he is called up,** by this very go of the skill. Whoever fled comes back by the step that digs, with food and a cure fetched first, as the old one is gone by then and a new one unhurt. Once he is dead, the second digging fetches nothing more.
- **How a guardian strikes is read from his script** (`blowsOf` and `guardianOf` in `knowledge/src/clues.ts`), run with each prayer on and off. The prayer that leaves the least of the hardest hit goes into the step: Protect from Magic for both. If he poisons, the digging wants an `Antipoison(3)` along, if the bank has one.
- **After a flight** the skill ends, and says that the clue is not solved, that the scroll is still there and that another guardian comes unhurt at the next digging.
- **Into the Wilderness** goes only food, what the clue takes and what the way takes (`emptyBag` in `skills/step.ts`), and coins only if the way takes them. What is worn goes along, as the warning says. Whoever is there already does not go back to a bank for room.
- **The ways** are `webs`, `jungle`, `shipyardGate` and `ogreCity` in `knowledge/src/passages.ts`. New in a link are `oneOf` (any of these things does it), `opens` (it only clears the way) and `keeps` (what it takes is not used up, however many such links follow each other). Whoever goes to such a web itself, as a guide does, ends up beside it with the web uncut. `World.missing` names one of several, preferably one that the bank has.
- **What a trail brings** (`knowledge/src/rewards.ts`) comes from running the script of each reward 4,000 times, and counts what the game itself takes an item to be worth: about 1,800 coins for an easy trail, 11,000 for a medium one and 110,000 for a hard one.
- **In the simulator,** parts of a window that are hidden are not there, and things in it only have a menu where the real game gives them one.

## Still open

- **What to do with a clue that cannot be done.** It keeps every other from dropping. The skill says so, and names dropping it as a possibility. It does not drop it by itself.
- **Clues as an objective,** such as "finish five hard trails", are not counted by `goal.ts`. Not planned until the owner asks for it.
- **Nobody has done a clue on a real server with this.** The first ones there should be watched, and what goes wrong becomes a test.
