/**
 * Different items that the game calls the same. The harness tells items apart by name, so these get
 * names of their own. Whoever has the wrong key in the bag would otherwise never look for the
 * right one. By the numbers and the keys of the pinned Content repository.
 */
const all: [id: number, key: string, name: string][] = [
  [275, 'closet_key', 'Key (manor closet)'],
  [280, 'sheepbonesa', 'Bones (sheep 1)'],
  [281, 'sheepbonesb', 'Bones (sheep 2)'],
  [282, 'sheepbonesc', 'Bones (sheep 3)'],
  [283, 'sheepbonesd', 'Bones (sheep 4)'],
  [293, 'golrie_key_waterfall_quest', 'A key (Golrie)'],
  [298, 'baxtorian_key_waterfall_quest', 'A key (Baxtorian)'],
  [423, 'mournerkeytw', 'Key (mourners)'],
  [425, 'pigeoncage', 'Pigeon cage (empty)'],
  [426, 'priest_gown', 'Priest gown (top)'],
  [428, 'priest_robe', 'Priest gown (bottom)'],
  [594, 'torch_lit', 'Torch (lit)'],
  [596, 'torch_unlit', 'Torch (unlit)'],
  [598, 'unlitarrow', 'Bronze fire arrows (unlit)'],
  [758, 'phoenixkey1', 'Key (Phoenix hideout)'],
  [759, 'phoenixkey2', 'Key (weapon store)'],
  [779, 'avan_crest', "Crest part (Avan's)"],
  [780, 'caleb_crest', "Crest part (Caleb's)"],
  [781, 'johnathon_crest', "Crest part (Johnathon's)"],
  [942, 'litarrow', 'Bronze fire arrows (lit)'],
  [1033, 'zamrobebottom', 'Zamorak robe (bottom)'],
  [1035, 'zamrobetop', 'Zamorak robe (top)'],
  [1481, 'caveorb1', 'Orb of light (flat rock)'],
  [1482, 'caveorb2', 'Orb of light (south)'],
  [1483, 'caveorb3', 'Orb of light (north)'],
  [1484, 'caveorb4', 'Orb of light (east)'],
  [1488, 'paladinbadge1', "Paladin's badge (Sir Jerro)"],
  [1489, 'paladinbadge2', "Paladin's badge (Sir Carl)"],
  [1490, 'paladinbadge3', "Paladin's badge (Sir Harry)"],
  [1535, 'mappart1', "Map part (Melzar's Maze)"],
  [1536, 'mappart2', 'Map part (Wormbrain)'],
  [1537, 'mappart3', 'Map part (Dwarven Mine)'],
  [1543, 'redkey', 'Key (red)'],
  [1544, 'orangekey', 'Key (orange)'],
  [1545, 'yellowkey', 'Key (yellow)'],
  [1546, 'bluekey', 'Key (blue)'],
  [1547, 'magentakey', 'Key (magenta)'],
  [1548, 'greenkey', 'Key (green)'],
  [1797, 'murdernecklacedust', 'Silver necklace (with flour)'],
  [1799, 'murdercupdust', 'Silver cup (with flour)'],
  [1801, 'murderbottledust', 'Silver bottle (with flour)'],
  [1803, 'murderbookdust', 'Silver book (with flour)'],
  [1805, 'murderneedledust', 'Silver needle (with flour)'],
  [1807, 'murderpotdust', 'Silver pot (with flour)'],
  [1808, 'murderthreadr', "Criminals' thread (red)"],
  [1809, 'murderthreadg', "Criminals' thread (green)"],
  [1810, 'murderthreadb', "Criminals' thread (blue)"],
  [1814, 'murderweapondust', "Criminals' dagger (with flour)"],
  [1967, 'magic_cabbage', 'Cabbage (Draynor Manor)'],
  [2399, 'silverlight_key_1', 'Key (Traiborn)'],
  [2400, 'silverlight_key_2', 'Key (Captain Rovin)'],
  [2401, 'silverlight_key_3', 'Key (drain)'],
  [2419, 'blondwig', 'Wig (blonde)'],
  [2421, 'plainwig', 'Wig (grey)'],
  [2404, 'carnilleanchestkey', 'Key (Carnillean chest)'],
  [2411, 'witches_shedkey', 'Key (witch shed)'],
  [2529, 'caveorb4dot', 'Orb of light (trap)'],
  [2832, 'trail_clue_medium_riddle001_key', 'Key (clue 1)'],
  [2834, 'trail_clue_medium_riddle002_key', 'Key (clue 2)'],
  [2836, 'trail_clue_medium_riddle003_key', 'Key (clue 3)'],
  [2838, 'trail_clue_medium_riddle004_key', 'Key (clue 4)'],
  [2840, 'trail_clue_medium_riddle005_key', 'Key (clue 5)'],
  [3164, 'tbwt_sliced_banana_in_karamja_rum', 'Karamjan rum (with banana slices)'],
  [3165, 'tbwt_banana_in_karamja_rum', 'Karamjan rum (with a banana)'],
  [3218, 'regicide_barrel_lid', 'Barrel bomb (no fuse)'],
  [3219, 'regicide_barrel_lid_fused', 'Barrel bomb (fused)'],
  [3222, 'regicide_barrel_naphtha_sulphar_mix', 'Naphtha mix (sulphur)'],
  [3223, 'regicide_barrel_naphtha_quicklime_mix', 'Naphtha mix (quicklime)'],
  [3606, 'trail_clue_medium_riddle007_key', 'Key (clue 7)'],
  [3608, 'trail_clue_medium_riddle008_key', 'Key (clue 8)'],
];

const byId = new Map(all.map(([id, , name]) => [id, name]));

/** What to call an item, by the number that the client knows it by. */
export function callItem(id: number, name: string): string {
  const own = byId.get(id);
  // Numbers may differ in another version of the game.
  return own?.startsWith(`${name} (`) ? own : name;
}

/** By the key that the game's scripts call an item by. */
export const namesakes: ReadonlyMap<string, { id: number; name: string }> = new Map(
  all.map(([id, key, name]) => [key, { id, name }]),
);
