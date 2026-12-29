import { filesFrom } from '../src/index.ts';

/**
 * A small invented world in the format of the content: two islands. On the first, a wall with a
 * door and a locked door, a house with a ladder and a cellar under a trapdoor. A ship goes to the
 * second one.
 */
const wall = (x: number, from: number, to: number, except: number[]) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((z) => !except.includes(z))
    .map((z) => `0 ${x} ${z}: 1 0 0`);
/** Crates around a room of 8 by 8 tiles. */
const ring = (x0: number, z0: number, [gapX, gapZ]: number[]) =>
  Array.from({ length: 100 }, (_, i) => [x0 + Math.floor(i / 10), z0 + (i % 10)] as const)
    .filter(([x, z]) => x === x0 || x === x0 + 9 || z === z0 || z === z0 + 9)
    .filter(([x, z]) => x !== gapX || z !== gapZ)
    .map(([x, z]) => `0 ${x} ${z}: 11 10 0`);
/** Water all round the island, and across it. */
const water = (blocked: (x: number, z: number) => boolean) => {
  const lines: string[] = [];
  for (let x = 0; x < 64; x++) {
    for (let z = 0; z < 64; z++) if (blocked(x, z)) lines.push(`0 ${x} ${z}: h1 f1`);
  }
  return lines;
};
const edge = (x: number, z: number) => x === 0 || z === 0 || x === 63 || z === 63;

const first = [
  '==== MAP ====',
  ...water(edge),
  '==== LOC ====',
  // The wall is on the west side of x=30, with a door at z=40 and a locked one at z=10.
  ...wall(30, 1, 62, [40, 10]),
  '0 30 40: 2 0 0',
  '0 30 10: 3 0 0',
  '0 12 12: 4 10 0',
  '1 12 12: 5 10 0',
  '0 20 20: 6 10 0',
  '0 50 50: 9 10 0',
  '0 40 8: 10 10 0',
  // A yard with a broken fence on its south side, and a vault with no way in.
  ...ring(36, 50, [40, 50]),
  '0 40 50: 12 10 0',
  ...ring(36, 20, []),
  // Another one, with a web across its entrance.
  ...ring(46, 6, [46, 10]),
  '0 46 10: 23 10 0',
  // A range and an anvil, not far from the bank.
  '0 52 40: 16 10 0',
  '0 56 40: 17 10 0',
  // A ladder that only a quest opens.
  '0 45 56: 18 10 0',
  // A cave that asks before it lets anyone in.
  '0 8 40: 19 10 0',
  '0 10 20: 20 10 0',
  // Two stalks of wheat, and the lever of a mill.
  '0 4 48: 21 10 0',
  '0 5 48: 21 10 0',
  // A fountain.
  '0 50 52: 24 10 0',
  '0 6 36: 22 10 0',
  '==== NPC ====',
  '0 25 30: 1',
  '0 60 30: 2',
  '0 10 30: 3',
  '0 15 45: 4',
  '0 10 55: 5',
  '0 20 55: 6',
  '0 5 50: 7',
  '0 52 51: 8',
  '0 4 25: 10',
  '==== OBJ ====',
  '0 5 5: 1 1',
];
const cellar = ['==== MAP ====', ...water(edge), '==== LOC ====', '0 20 20: 8 10 0'];
/** The square of the maze: a wall across it, with one door for each direction. */
const maze = [
  '==== MAP ====',
  ...water(edge),
  '==== LOC ====',
  ...wall(20, 1, 62, [10, 50]),
  '0 20 10: 13 0 0',
  '0 20 50: 14 0 0',
  // The shrine behind the last wall, and walls around it.
  '0 30 32: 15 0 2',
  '0 30 31: 1 0 2',
  '0 30 33: 1 0 2',
  ...[31, 32, 33].flatMap((n) => [`0 34 ${n}: 1 0 0`, `0 ${n} 30: 1 0 1`, `0 ${n} 34: 1 0 3`]),
  '0 31 31: 3634 10 0',
];
const second = ['==== MAP ====', ...water(edge), '==== LOC ===='];

export const files = filesFrom(
  new Map(
    Object.entries({
      'maps/m50_50.jm2': first.join('\n'),
      'maps/m50_150.jm2': cellar.join('\n'),
      'maps/m46_49.jm2': second.join('\n'),
      'maps/m44_52.jm2': second.join('\n'),
      'maps/m45_71.jm2': maze.join('\n'),
      'maps/labels.txt':
        '=Hometown,3205,3205,1\n=Duck/pond,3240,3250,0\n=Kingdom,3230,3230,2\n=Old/yard,3240,3254,0\n=Vault,3240,3224,0',
      'maps/multiway.csv': '',
      'pack/loc.pack':
        '1=wall\n2=door\n3=locked_door\n4=ladder\n5=ladder_top\n6=trapdoor\n7=trapdoor_open\n8=cellar_ladder\n9=bank_booth\n10=gem_rocks\n11=crate\n12=broken_fence\n13=maze_own_side\n14=maze_other_side\n15=maze_both_sides\n16=range\n17=anvil\n18=quest_ladder\n19=cave\n20=altar\n21=wheat\n22=mill_lever\n23=bigweb_slashable\n24=fountain\n3634=shrine',
      'pack/npc.pack':
        '1=ogre\n2=seaman_lorris\n3=smith\n4=keeper\n5=gnomepilot\n6=regicidegeneralshopkeeper\n7=shipmonk\n8=banker\n9=druid\n10=cow',
      'pack/obj.pack':
        '1=gem\n2=coins\n3=box\n4=pickaxe\n5=logs\n6=statue\n7=raw_shrimp\n8=shrimp\n9=burnt_shrimp\n10=bronze_bar\n11=hammer\n12=bronze_dagger\n13=knife\n14=shortbow_u\n15=longbow_u\n16=tinderbox\n17=lawrune\n18=airrune\n19=earthrune\n20=antipoison2\n21=bow\n22=arrow\n23=grain\n24=bucket\n25=milk\n26=bones\n27=trail_clue_easy_old\n28=trail_clue_easy_new\n29=bucket_empty\n30=bucket_water\n31=clay\n32=softclay',
      'pack/varp.pack': '84=prayer1\n87=prayer4\n95=prayer12\n97=prayer14',
      'pack/model.pack': '41=track_curve\n42=track_straight',
      'pack/interface.pack':
        '8871=skill_multi2:makex_a\n8872=skill_multi2:make10_a\n8873=skill_multi2:make5_a\n8874=skill_multi2:make1_a\n8875=skill_multi2:makex_b\n8876=skill_multi2:make10_b\n8877=skill_multi2:make5_b\n8878=skill_multi2:make1_b\n824=glidermap:com_22\n827=glidermap:com_25\n5623=prayer:prayer_shield\n5621=prayer:prayer_cloak\n5610=prayer:prayer_arms\n5613=prayer:prayer_mighty',
      'scripts/questlist.if': `
[title]
type=text
text=Quests
[tale]
type=text
buttontype=normal
text=A Short Tale
[grandtree]
type=text
buttontype=normal
text=The Grand Tree
`,
      'scripts/interface/prayer.if': `
[prayer_cloak]
type=graphic
buttontype=toggle
script1op1=pushvar,prayer12
script1=eq,1
[prayer_shield]
type=graphic
buttontype=toggle
script1op1=pushvar,prayer14
script1=eq,1
[prayer_arms]
type=graphic
buttontype=toggle
script1op1=pushvar,prayer1
script1=eq,1
[prayer_mighty]
type=graphic
buttontype=toggle
script1op1=pushvar,prayer4
script1=eq,1
[tooltip_mighty]
type=text
text=Level 4\\nMighty Arms
[tooltip_mighty_does]
type=text
text=Increases your strength\\nby 10%
`,
      'scripts/interface/magic.if': `
[air_dart]
type=graphic
buttontype=target
actiontarget=npc
action=Air Dart
[earth_dart]
type=graphic
buttontype=target
actiontarget=npc
action=Earth Dart
[wind_strike]
type=graphic
buttontype=target
actiontarget=npc
action=Wind Strike
`,
      'scripts/all.constant': `
^prayer_shield = 1
^prayer_cloak = 2
^air_dart = 1
^earth_dart = 2
^wind_strike = 3
^tale_complete = 5
^grandtree_complete = 9
^ta_quir_priw = 0_50_50_10_52
^kar_hewo = 0_46_49_30_30
`,
      'scripts/all.loc': `
[wall]
name=Wall
[door]
name=Door
op1=Open
category=door_closed
[locked_door]
name=Door
op1=Open
[ladder]
name=Ladder
op1=Climb-up
[ladder_top]
name=Ladder
op1=Climb-down
[trapdoor]
name=Trapdoor
op1=Open
param=next_loc_stage,trapdoor_open
[trapdoor_open]
name=Trapdoor
op1=Climb-down
[cellar_ladder]
name=Ladder
op1=Climb-up
[bank_booth]
name=Bank booth
op1=Use
[gem_rocks]
name=Rocks
op1=Mine
[crate]
name=Crate
[quest_ladder]
name=Ladder
op1=Climb-up
[cave]
name=Cave
op1=Search
[broken_fence]
name=Broken fence
op1=Climb-over
[maze_own_side]
name=Wall
op1=Open
param=approach_direction,1
category=macro_maze_wall_door
[maze_other_side]
name=Wall
op1=Open
param=approach_direction,2
category=macro_maze_wall_door
[maze_both_sides]
name=Wall
op1=Open
param=approach_direction,0
category=macro_maze_wall_door
[range]
name=Range
category=cooking_oven
[anvil]
name=Anvil
category=anvil
[altar]
name=Altar
op1=Pray-at
category=prayer_altar
[wheat]
name=Wheat
op2=Pick
[fountain]
name=Fountain
category=watersource
[bigweb_slashable]
name=Web
op1=Slash
[mill_lever]
name=Hopper controls
op1=Operate
param=hopper_coord,0_50_50_6_38
param=millbase_coord,0_50_50_8_36
[shrine]
name=Strange shrine
op1=Touch
width=3
length=3
`,
      'scripts/pick/pickables.rs2': `
[oploc2,wheat] ~pickup_loc_floor(loc_coord, grain, 20, true);
`,
      // The game gives these at once, and holds the character for a moment after that.
      'scripts/water.rs2': `
[oplocu,_watersource]
if (last_useitem = bucket_empty) {
  inv_del(inv, bucket_empty, 1);
  inv_add(inv, bucket_water, 1);
  mes("You fill it.");
  p_delay(0);
}

[opheldu,clay]
if (last_useitem = bucket_water) {
  mes("You mix them.");
  inv_del(inv, clay, 1);
  inv_del(inv, bucket_water, 1);
  inv_add(inv, bucket_empty, 1);
  inv_add(inv, softclay, 1);
  p_delay(1);
  mes("It is soft now.");
}
`,
      'scripts/cow/cow_milking.rs2': `
[opnpcu,cow]
if (last_useitem = bucket) {
  inv_add(inv, milk, 1);
}
`,
      'scripts/all.npc': `
[cow]
name=Cow
[druid]
name=Druid
vislevel=13
hitpoints=20
op2=Attack
[ogre]
name=Ogre
op2=Attack
vislevel=53
hitpoints=60
strength=45
huntmode=angry
huntrange=3
wanderrange=2
respawnrate=50
[seaman_lorris]
name=Seaman Lorris
op1=Talk-to
[smith]
name=Bert
op1=Talk-to
op3=Trade
param=owned_shop,picks
param=shop_sell_multiplier,1000
param=shop_buy_multiplier,600
param=shop_delta,20
param=shop_title,Bert's Picks.
[keeper]
name=Shop keeper
op1=Talk-to
op3=Trade
param=owned_shop,general
param=shop_sell_multiplier,1300
param=shop_buy_multiplier,400
param=shop_delta,30
param=shop_title,Hometown General Store
[gnomepilot]
name=Gnome pilot
op1=Talk-to
[regicidegeneralshopkeeper]
name=Quartermaster
op1=Talk-to
[shipmonk]
name=Monk
op1=Talk-to
[banker]
name=Banker
op1=Talk-to
`,
      'scripts/all.hunt': `
[angry]
type=player
find_newmode=opplayer2
check_nottoostrong=on
`,
      'scripts/all.dbrow': `
[gem_rock_table]
table=mining_table
data=rock,gem_rocks
data=rock_output,gem
data=rock_level,1
data=rock_exp,50
[cook_shrimp]
table=cooking_generic
data=uncooked,raw_shrimp
data=cooked,shrimp
data=burnt,burnt_shrimp
data=levelrequired,1
data=experience,300
data=successchance,128,512
[shrimp_heals]
table=consume_table
data=consumable,shrimp
data=stat_heal,hitpoints,3,0
[smith_dagger]
table=smithing
data=product,bronze_dagger
data=bar,bronze_bar
data=bar_amount,1
data=levelrequired,1
data=product_amount,1
[oak_bows]
table=fletch_bow_table
data=log,logs
data=shortbow,shortbow_u,1,165
data=longbow,longbow_u,25,250
[magic_spell_teleport_lumbridge]
table=magic_spell_table
data=levelrequired,31
data=runesrequired,earthrune,1,airrune,3,lawrune,1
data=experience,410
data=tele_coord,0_50_50_21_18
[magic_spell_wind_strike]
table=magic_spell_table
data=spell,^wind_strike
data=levelrequired,1
data=runesrequired,airrune,1
data=experience,55
data=maxhit,2
[prayer_cloak]
table=prayers
data=prayer,^prayer_cloak
data=name,Invisible Cloak
data=level,3
[prayer_shield]
table=prayers
data=prayer,^prayer_shield
data=name,Invisible Shield
data=level,5
[prayer_arms]
table=prayers
data=prayer,^prayer_arms
data=prayer_deactivate,^prayer_mighty
data=name,Arms
data=level,2
[prayer_mighty]
table=prayers
data=prayer,^prayer_mighty
data=prayer_deactivate,^prayer_arms
data=name,Mighty Arms
data=level,4
[air_dart_spell]
table=magic_spell_table
data=spell,^air_dart
data=levelrequired,1
data=runesrequired,airrune,1
data=experience,55
data=maxhit,2
[earth_dart_spell]
table=magic_spell_table
data=spell,^earth_dart
data=levelrequired,1
data=runesrequired,earthrune,1
data=experience,95
data=maxhit,4
`,
      'scripts/all.obj': `
[grain]
name=Grain
[bucket]
name=Bucket
[milk]
name=Bucket of milk
[bucket_empty]
name=Empty bucket
[bucket_water]
name=Bucket of water
[clay]
name=Clay
[softclay]
name=Soft clay
[gem]
name=Pretty gem
desc=It shines.
cost=70
[coins]
name=Coins
stackable=yes
[box]
name=Strange box
iop1=Open
[lamp]
name=Lamp
iop1=Rub
[pickaxe]
name=Bronze pickaxe
cost=10
[logs]
name=Oak logs
cost=20
[statue]
name=Statue
cost=100
[unidentified_guam]
name=Herb
iop1=Identify
[unidentified_tarromin]
name=Herb
iop1=Identify
[guam_leaf]
name=Guam leaf
param=identified_herb_level,3
param=identified_herb_exp,25
param=identified_herb_message,This herb is a guam leaf.
[tarromin]
name=Tarromin
param=identified_herb_level,11
param=identified_herb_exp,50
param=identified_herb_message,This herb is a tarromin.
[raw_shrimp]
name=Raw shrimps
[shrimp]
name=Shrimps
iop1=Eat
[burnt_shrimp]
name=Burnt shrimp
[bones]
name=Bones
category=bones
iop1=Bury
[bronze_bar]
name=Bronze bar
[hammer]
name=Hammer
[bronze_dagger]
name=Bronze dagger
category=weapon_stab
[knife]
name=Knife
[shortbow_u]
name=Oak shortbow
[longbow_u]
name=Oak longbow
[tinderbox]
name=Tinderbox
[lawrune]
name=Law rune
stackable=yes
[airrune]
name=Air rune
stackable=yes
[earthrune]
name=Earth rune
stackable=yes
[antipoison2]
name=Antipoison(2)
iop1=Drink
[prayerdose2]
name=Prayer potion(2)
iop1=Drink
[prayerdose1]
name=Prayer potion(1)
iop1=Drink
[vial]
name=Vial
[trail_clue_easy_old]
name=Clue scroll
desc=Ask the monk.
cost=2
[trail_clue_easy_new]
name=Clue scroll
desc=Nobody hands this out.
[bow]
name=Shortbow
weight=1kg
iop2=Wield
wearpos=righthand
category=weapon_bow
param=damagetype,^ranged_style
param=attackrange,7
param=attackrate,4
[arrow]
name=Bronze arrow
stackable=yes
iop2=Wield
wearpos=quiver
param=rangebonus,7
`,
      'scripts/all.enum': `
[prayer_drain_effects]
val=^prayer_mighty,6
val=^prayer_shield,12
[trail_easy_enum]
val=1,trail_clue_easy_old
`,
      'scripts/all.struct': `
[smithing_bronze_bar]
param=xpperbar,125
`,
      'scripts/all.inv': `
[picks]
allstock=no
stock1=pickaxe,5,100
[general]
allstock=yes
stock1=statue,2,100
[camp]
allstock=no
stock1=knife,5,100
`,
      'scripts/herbs.rs2': `
[ai_queue3,druid]
def_int $random = random(128);
if ($random < 32) {
  obj_add(npc_coord, ~randomherb, ^lootdrop_duration);
}
~trail_easycluedrop(64, npc_coord);

[proc,randomherb]()(namedobj, int)
def_int $random = random(4);
if ($random < 1) {
  return (unidentified_guam, 1);
} else if ($random < 4) {
  return (unidentified_tarromin, 1);
}

[opheld1,unidentified_guam]
~attempt_identify_herb(guam_leaf, last_slot());

[opheld1,unidentified_tarromin]
~attempt_identify_herb(tarromin, last_slot());

[proc,attempt_identify_herb](namedobj $herb, int $slot)
if (stat(herblore) < oc_param($herb, identified_herb_level)) {
  mes("You cannot identify this herb.");
  mes("You need a higher Herblore level.");
  return;
}
inv_setslot(inv, $slot, $herb, 1);
mes(oc_param($herb, identified_herb_message));
stat_advance(herblore, oc_param($herb, identified_herb_exp));
`,
      'scripts/all.rs2': `
[oploc1,_door_closed]
~open_door(loc_coord);

[proc,open_door](coord $at)
loc_del(100);

[oploc1,locked_door]
if (%some_quest < 5) {
  mes("The door is locked.");
  return;
}
loc_del(100);

[if_button,questlist:tale]
def_string $text = "I can start this quest by speaking to the cook.";
if (%tale = 1) {
  $text = "The cook wants an egg. I should look for one in the woods.";
  if (%tale_egg = 1) {
    $text = "I have hidden the egg in a crate, and now it is on a ship.";
  }
  if (getbit_range(%tale_fences, 5, 10) = 63) {
    $text = "I have mended all of the fences.";
  }
}
~quest_journal("A Short Tale", $text);

[proc,update_questlist]
~send_quest_progress_colour(questlist:tale, %tale, ^tale_complete);
~send_quest_progress_colour(questlist:grandtree, %grandtree, ^grandtree_complete);

[oploc1,_prayer_altar]
stat_add(prayer, sub(stat_base(prayer), stat(prayer)), 0);

[opheld1,_bones]
inv_delslot(inv, last_slot);
stat_advance(prayer, 45);

[opheld1,prayerdose2]
inv_setslot(inv, last_slot, prayerdose1, 1);
stat_heal(prayer, 7, 25);

[opheld1,prayerdose1]
inv_setslot(inv, last_slot, vial, 1);
stat_heal(prayer, 7, 25);

[if_button,prayer:prayer_shield]
if (%prayer14 = 1 | stat(prayer) < 1) {
  %prayer14 = 0;
  return;
}
%prayer14 = 1;
%prayer12 = 0;
settimer(prayer_tires, 5);

[if_button,prayer:prayer_cloak]
%prayer12 = sub(1, %prayer12);
%prayer14 = 0;

[if_button,prayer:prayer_mighty]
if (%prayer4 = 1 | stat(prayer) < 1) {
  %prayer4 = 0;
  return;
}
%prayer4 = 1;
settimer(prayer_wears, 10);

[timer,prayer_wears]
if (%prayer4 = 0) {
  cleartimer(prayer_wears);
  return;
}
stat_sub(prayer, 1, 0);
if (stat(prayer) = 0) {
  %prayer4 = 0;
}

[timer,prayer_tires]
if (%prayer14 = 0) {
  cleartimer(prayer_tires);
  return;
}
stat_sub(prayer, 1, 0);
if (stat(prayer) = 0) {
  %prayer14 = 0;
}

[opnpc1,shipmonk]
if (inv_total(inv, trail_clue_easy_old) > 0) ~progress_clue_easy(trail_clue_easy_old, "Well.");

[oploc1,cave]
~mesbox("It is dark in there.");
@multi2("I will go in.", enter_cave, "No, thanks.", leave_cave);
[label,enter_cave]
~mesbox("You climb down.");
p_telejump(0_50_150_10_10);
[label,leave_cave]
mes("You go away.");
[oploc1,quest_ladder]
if (%tale < ^tale_complete) {
  mes("Not yet.");
  return;
}
p_telejump(movecoord(coord, 0, 2, 0));

[proc,has_entrana_restricted_items]()(boolean)
if (inv_totalcat(inv, weapon_stab) > 0) return (true);
return (false);

[opnpc1,regicidegeneralshopkeeper]
if (%tale < ^tale_complete) {
  ~chatnpc("Go away.");
  return;
}
~openshop(camp, 400, 1300, 30, "Camp Stores.");

[oploc1,ladder] p_telejump(movecoord(coord, 0, 1, 0));
[oploc1,ladder_top] p_telejump(movecoord(coord, 0, -1, 0));
[oploc1,trapdoor] loc_change(trapdoor_open, 100);
[oploc1,trapdoor_open] p_telejump(movecoord(coord, 0, 0, 6400));
[oploc1,cellar_ladder] p_telejump(movecoord(coord, 0, 0, -6400));

[oploc1,broken_fence]
def_coord $end = loc_coord;
if (coordz(coord) >= coordz(loc_coord)) {
  $end = movecoord(loc_coord, 0, 0, -1);
}
if (%fence_used > map_clock) {
  mes("The fence is being climbed by someone else.");
  return;
}
%fence_used = calc(map_clock + 3);
p_exactmove(coord, $end, 0, 60, 0);
`,
    }),
  ),
);
