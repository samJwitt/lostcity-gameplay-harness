/**
 * Different items that the game calls the same. The harness tells items apart by name, so these get
 * names of their own. Whoever has the wrong key in the bag would otherwise never look for the
 * right one. By the numbers and the keys of the pinned Content repository.
 */
const all: [id: number, key: string, name: string][] = [
  [91, 'guamvial', 'Unfinished potion (guam)'],
  [93, 'marrentillvial', 'Unfinished potion (marrentill)'],
  [95, 'tarrominvial', 'Unfinished potion (tarromin)'],
  [97, 'harralandervial', 'Unfinished potion (harralander)'],
  [99, 'ranarrvial', 'Unfinished potion (ranarr)'],
  [101, 'iritvial', 'Unfinished potion (irit)'],
  [103, 'avantoevial', 'Unfinished potion (avantoe)'],
  [105, 'kwuarmvial', 'Unfinished potion (kwuarm)'],
  [107, 'cadantinevial', 'Unfinished potion (cadantine)'],
  [109, 'dwarfweedvial', 'Unfinished potion (dwarf weed)'],
  [111, 'torstolvial', 'Unfinished potion (torstol)'],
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
  // What is in it, by where the scorpions were: in the dungeon, the outpost and the monastery.
  [456, 'scorpioncageempty', 'Scorpion cage (empty)'],
  [457, 'scorpioncagea', 'Scorpion cage (dungeon)'],
  [458, 'scorpioncageab', 'Scorpion cage (dungeon and outpost)'],
  [459, 'scorpioncageac', 'Scorpion cage (dungeon and monastery)'],
  [460, 'scorpioncageb', 'Scorpion cage (outpost)'],
  [461, 'scorpioncagebc', 'Scorpion cage (outpost and monastery)'],
  [462, 'scorpioncagec', 'Scorpion cage (monastery)'],
  [463, 'scorpioncagefull', 'Scorpion cage (full)'],
  [594, 'torch_lit', 'Torch (lit)'],
  [596, 'torch_unlit', 'Torch (unlit)'],
  [598, 'unlitarrow', 'Bronze fire arrows (unlit)'],
  [715, 'thkaramjamapcomp', 'Radimus notes (complete)'],
  [723, 'goldbowl_water', 'Golden bowl (plain water)'],
  [724, 'goldbowl_pure', 'Golden bowl (pure water)'],
  [725, 'goldbowlbless_water', 'Golden bowl (blessed, plain water)'],
  [726, 'goldbowlbless_pure', 'Golden bowl (blessed, pure water)'],
  [736, 'yommiseeds_germ', 'Yommi tree seeds (germinated)'],
  [745, 'heartcrystal_glow', 'Heart crystal (glowing)'],
  [758, 'phoenixkey1', 'Key (Phoenix hideout)'],
  [759, 'phoenixkey2', 'Key (weapon store)'],
  // The scripts have the names of these two the wrong way round.
  [779, 'avan_crest', "Crest part (Caleb's)"],
  [780, 'caleb_crest', "Crest part (Avan's)"],
  [781, 'johnathon_crest', "Crest part (Johnathon's)"],
  [789, 'grandtree_twigt', 'Twigs (T)'],
  [790, 'grandtree_twigu', 'Twigs (U)'],
  [791, 'grandtree_twigz', 'Twigs (Z)'],
  [792, 'grandtree_twigo', 'Twigs (O)'],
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
  [2380, 'powering_crystal1', 'Crystal (Grew)'],
  [2381, 'powering_crystal2', 'Crystal (mad skavid)'],
  [2382, 'powering_crystal3', 'Crystal (shamans)'],
  [2383, 'powering_crystal4', 'Crystal (Rock of Dalgroth)'],
  [2389, 'jangervial', 'Vial (jangerberries)'],
  [2390, 'guamjangervial', 'Vial (guam and jangerberries)'],
  [2394, 'ogre_potion', 'Potion (ogre)'],
  [2399, 'silverlight_key_1', 'Key (Traiborn)'],
  [2400, 'silverlight_key_2', 'Key (Captain Rovin)'],
  [2401, 'silverlight_key_3', 'Key (drain)'],
  [2404, 'carnilleanchestkey', 'Key (Carnillean chest)'],
  [2411, 'witches_shedkey', 'Key (witch shed)'],
  [2419, 'blondwig', 'Wig (blonde)'],
  [2421, 'plainwig', 'Wig (grey)'],
  [2483, 'lantadymevial', 'Unfinished potion (lantadyme)'],
  [2529, 'caveorb4dot', 'Orb of light (trap)'],
  [2832, 'trail_clue_medium_riddle001_key', 'Key (clue 1)'],
  [2834, 'trail_clue_medium_riddle002_key', 'Key (clue 2)'],
  [2836, 'trail_clue_medium_riddle003_key', 'Key (clue 3)'],
  [2838, 'trail_clue_medium_riddle004_key', 'Key (clue 4)'],
  [2840, 'trail_clue_medium_riddle005_key', 'Key (clue 5)'],
  [2953, 'bucket_murkywater', 'Bucket of water (murky)'],
  [2954, 'bucket_blessedwater', 'Bucket of water (blessed)'],
  [2957, 'druid_pouch_empty', 'Druid pouch (empty)'],
  [2958, 'druid_pouch', 'Druid pouch (filled)'],
  [2967, 'filliman_journal', 'Journal (Filliman)'],
  [3109, 'death_cannonball_red', 'Stone ball (red)'],
  [3110, 'death_cannonball_blue', 'Stone ball (blue)'],
  [3111, 'death_cannonball_yellow', 'Stone ball (yellow)'],
  [3112, 'death_cannonball_purple', 'Stone ball (purple)'],
  [3113, 'death_cannonball_green', 'Stone ball (green)'],
  [3002, 'toadflaxvial', 'Unfinished potion (toadflax)'],
  [3004, 'snapdragonvial', 'Unfinished potion (snapdragon)'],
  [3128, 'tbwt_burnt_jogre_bones_in_raw_karambwanji_paste', 'Pasty jogre bones (burnt)'],
  [3129, 'tbwt_burnt_jogre_bones_in_cooked_karambwanji_paste', 'Pasty jogre bones (burnt, cooked)'],
  [3130, 'tbwt_burnt_jogre_bones_marinated_in_karambwanji', "Marinated j' bones (burnt)"],
  [3131, 'tbwt_jogre_bones_in_raw_karambwanji_paste', 'Pasty jogre bones (not burnt)'],
  [3132, 'tbwt_jogre_bones_in_cooked_karambwanji_paste', 'Pasty jogre bones (cooked)'],
  [3133, 'tbwt_jogre_bones_marinated_in_karambwanji', "Marinated j' bones (not burnt)"],
  [3146, 'tbwt_poorly_cooked_karambwan', 'Cooked karambwan (poorly)'],
  [3152, 'tbwt_raw_karambwan_paste', 'Karambwan paste (raw)'],
  [3153, 'tbwt_poisonous_karambwan_paste', 'Karambwan paste (poisonous)'],
  [3154, 'tbwt_cooked_karambwan_paste', 'Karambwan paste (cooked)'],
  [3155, 'tbwt_raw_karambwanji_paste', 'Karambwanji paste (raw)'],
  [3156, 'tbwt_cooked_karambwanji_paste', 'Karambwanji paste (cooked)'],
  [3157, 'tbwt_karambwan_vessel', 'Karambwan vessel (empty)'],
  [3159, 'tbwt_karambwan_vessel_loaded_with_karambwanji', 'Karambwan vessel (loaded)'],
  [3164, 'tbwt_sliced_banana_in_karamja_rum', 'Karamjan rum (with banana slices)'],
  [3165, 'tbwt_banana_in_karamja_rum', 'Karamjan rum (with a banana)'],
  [3218, 'regicide_barrel_lid', 'Barrel bomb (no fuse)'],
  [3219, 'regicide_barrel_lid_fused', 'Barrel bomb (fused)'],
  [3222, 'regicide_barrel_naphtha_sulphar_mix', 'Naphtha mix (sulphur)'],
  [3223, 'regicide_barrel_naphtha_quicklime_mix', 'Naphtha mix (quicklime)'],
  [3179, 'mm_small_ninja_monkey_bones', 'Monkey bones (small ninja monkey)'],
  [3180, 'mm_medium_ninja_monkey_bones', 'Monkey bones (medium ninja monkey)'],
  [3181, 'mm_normal_gorilla_monkey_bones', 'Monkey bones (gorilla)'],
  [3182, 'mm_bearded_gorilla_monkey_bones', 'Monkey bones (bearded gorilla)'],
  [3183, 'mm_normal_monkey_bones', 'Monkey bones (Karamja monkey)'],
  [3185, 'mm_small_zombie_monkey_bones', 'Monkey bones (small zombie monkey)'],
  [3186, 'mm_large_zombie_monkey_bones', 'Monkey bones (large zombie monkey)'],
  [3406, 'ashesvial', 'Unfinished potion (ashes)'],
  [3606, 'trail_clue_medium_riddle007_key', 'Key (clue 7)'],
  [3608, 'trail_clue_medium_riddle008_key', 'Key (clue 8)'],
  // The tiles of the puzzle in the hangar of Monkey Madness, in the order that they belong in.
  ...Array.from({ length: 24 }, (_, i): [number, string, string] => {
    const n = i + 1;
    return [
      3902 + 2 * n,
      `reinitialisation_${String(n).padStart(2, '0')}`,
      `Sliding button (${n})`,
    ];
  }),
  // The pieces of the puzzle boxes of clue scrolls, in the same way. There are three pictures.
  ...(
    [
      [2749, 'b'],
      [3619, 'c'],
      [3643, 'd'],
    ] as const
  ).flatMap(([first, picture]) =>
    Array.from({ length: 24 }, (_, i): [number, string, string] => [
      first + i,
      `trail_slidingpuzzle${picture}${String(i + 1).padStart(2, '0')}`,
      `Sliding piece (${i + 1})`,
    ]),
  ),
  [4022, 'mm_amulet_of_monkey_speak_without_string', "M'speak amulet (unstrung)"],
  [4024, 'mm_monkey_greegree_for_small_ninja_monkey', 'Monkey greegree (small ninja monkey)'],
  [4025, 'mm_monkey_greegree_for_medium_ninja_monkey', 'Monkey greegree (medium ninja monkey)'],
  [4026, 'mm_monkey_greegree_for_normal_gorilla', 'Monkey greegree (gorilla)'],
  [4027, 'mm_monkey_greegree_for_bearded_gorilla', 'Monkey greegree (bearded gorilla)'],
  [4028, 'mm_monkey_greegree_for_ancient_monkey_skull', 'Monkey greegree (ancient monkey)'],
  [4029, 'mm_monkey_greegree_for_small_zombie_monkey', 'Monkey greegree (small zombie monkey)'],
  [4030, 'mm_monkey_greegree_for_large_zombie_monkey', 'Monkey greegree (large zombie monkey)'],
  [4031, 'mm_monkey_greegree_for_normal_monkey', 'Monkey greegree (Karamja monkey)'],
  [4084, 'trollromance_toboggon_waxed', 'Sled (waxed)'],
];

/**
 * What every clue scroll is called, whatever it asks for. Only its number says which one it is, so
 * that becomes a part of its name: "Clue scroll (2677)".
 */
export const CLUE_SCROLL = 'Clue scroll';
export const isClueScroll = (name: string): boolean => name.startsWith(`${CLUE_SCROLL} (`);
/** What clue scrolls are called together, and everything else by its own name. */
export const withoutNumber = (name: string): string => (isClueScroll(name) ? CLUE_SCROLL : name);

const byId = new Map(all.map(([id, , name]) => [id, name]));

/** What to call an item, by the number that the client knows it by. */
export function callItem(id: number, name: string): string {
  if (name === CLUE_SCROLL) return `${CLUE_SCROLL} (${id})`;
  const own = byId.get(id);
  // Numbers may differ in another version of the game.
  return own?.startsWith(`${name} (`) ? own : name;
}

/** By the key that the game's scripts call an item by. */
export const namesakes: ReadonlyMap<string, { id: number; name: string }> = new Map(
  all.map(([id, key, name]) => [key, { id, name }]),
);
