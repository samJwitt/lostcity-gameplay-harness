import { describe, expect, it } from 'vitest';
import { openContent, readWearables } from '../src/index.ts';

const files: Record<string, string> = {
  'scripts/arms.obj': `
[odd_axe]
name=Odd axe
wearpos=righthand
category=weapon_axe
param=attackrate,6
param=slashattack,12
param=strengthbonus,9
[pole]
name=Pole
wearpos=righthand
wearpos2=lefthand
category=weapon_other
[hat]
name=Hat
wearpos=hat
param=stabdefence,3
[stone]
name=Stone`,
  'scripts/arms.dbrow': `
[weapon_axe_table]
table=combat_style_table
data=damagestyle,^style_melee_accurate
data=damagestyle,^style_melee_aggressive
data=damagestyle,^style_melee_controlled
data=damagetype,^slash_style
data=damagetype,^crush_style
data=damagetype,^stab_style`,
  'scripts/arms.rs2': `
[proc,combat_get_weapon_style_data](obj $weapon)(dbrow)
switch_category(oc_category($weapon)) {
    case weapon_axe : return(weapon_axe_table);
}

[opheld2,odd_axe] @levelrequire_tale_attack(30, last_slot);

[label,levelrequire_tale_attack](int $level, int $slot)
if (%tale < ^tale_complete) {
    mes("You have to finish the tale first.");
    return;
}
@levelrequire_attack($level, $slot);

[label,levelrequire_attack](int $level, int $slot)
if (stat_base(attack) < $level) {
    return;
}

[proc,update_questlist]
~send_quest_progress_colour(questlist:tale, %tale, ^tale_complete);`,
  'scripts/questlist.if': `
[tale]
type=text
buttontype=normal
text=A Short Tale`,
};
const content = openContent({
  list: (folder) =>
    Object.keys(files)
      .filter((f) => f.startsWith(`${folder}/`))
      .map((f) => f.slice(folder.length + 1)),
  read: (folder, file) => files[`${folder}/${file}`] ?? '',
});

describe('what can be worn', () => {
  const all = readWearables(content);

  it('has its numbers, its buttons, and what it takes', () => {
    expect(Object.keys(all)).toEqual(['Odd axe', 'Pole', 'Hat']);
    expect(all['Odd axe']).toEqual({
      slot: 3,
      levels: { attack: 30 },
      quest: 'A Short Tale',
      bonuses: { slashattack: 12, strengthbonus: 9 },
      rate: 6,
      ways: [
        { trains: 'attack', hits: 'slash' },
        { trains: 'strength', hits: 'crush' },
        { trains: 'shared', hits: 'stab' },
      ],
    });
  });

  it('may take both hands, or be no weapon at all', () => {
    expect(all['Pole']).toEqual({ slot: 3, levels: {}, bonuses: {}, isTwoHanded: true, rate: 4 });
    expect(all['Hat']).toEqual({ slot: 0, levels: {}, bonuses: { stabdefence: 3 } });
  });
});
