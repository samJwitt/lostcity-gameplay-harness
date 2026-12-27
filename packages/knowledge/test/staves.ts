import type { Files } from '../src/index.ts';

const more: Record<string, string> = {
  'staves.obj': `
[breeze_staff]
name=Breeze staff
wearpos=righthand
category=weapon_staff
iop2=Wield
param=attackrate,4
param=magicattack,12
param=crushattack,3
[odd_club]
name=Odd club
wearpos=righthand
category=weapon_odd
iop2=Wield
param=crushattack,3`,
  'staves.dbrow': `
[breeze_row]
table=magic_staff_table
data=staff,breeze_staff
data=rune,airrune`,
  'auto_cast.rs2': `
[if_button,tab_staff:auto_choose] @open_autocast_interface;
[if_button,staff_spells:ssb0] @set_autocast_spell(^air_dart);
[if_button,staff_spells:ssb1] @set_autocast_spell(^earth_dart);
[label,open_autocast_interface]
if_settab(staff_spells, 0);
[if_button,staff_spells:cancelspell]
~initalltabs;
[label,set_autocast_spell](int $spell)
%autocast_spell = $spell;
[if_button,tab_staff:auto_toggle]
%attackstyle_magic = togglebit(%attackstyle_magic, 0);`,
};
const buttons = [
  '7001=tab_staff:auto_choose',
  '7002=tab_staff:auto_toggle',
  '7003=staff_spells:ssb0',
  '7004=staff_spells:ssb1',
  '7005=staff_spells:cancelspell',
].join('\n');

/** The invented world with a staff that stands for air runes, and the buttons for casting by itself. */
export const withStaves = (files: Files): Files => ({
  list: (folder) => [...files.list(folder), ...(folder === 'scripts' ? Object.keys(more) : [])],
  read: (folder, file) =>
    more[file] ?? files.read(folder, file) + (file === 'interface.pack' ? `\n${buttons}` : ''),
});
