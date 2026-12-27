import { expect, it } from 'vitest';
import { openContent, readAimed, readAutocast, readWearables } from '../src/index.ts';
import { describeWearable } from '../src/wearables.ts';
import { withStaves } from './staves.ts';
import { files } from './world.ts';

const content = openContent(withStaves(files));

it('knows which runes a staff stands for', () => {
  const all = readWearables(content);
  expect(all['Breeze staff']).toMatchObject({ isStaff: true, gives: ['Air rune'] });
  expect(all['Odd club']).not.toHaveProperty('isStaff');
  expect(describeWearable(all['Breeze staff']!)).toContain('any number of Air runes');
});

it('knows the buttons for casting by itself, and the spells that have one', () => {
  expect(readAutocast(content)).toMatchObject({ choose: 7001, toggle: 7002, cancel: 7005 });
  const choices = readAimed(content).map(({ spell, choice }) => [spell, choice]);
  expect(choices).toEqual([
    ['Air Dart', 7003],
    ['Earth Dart', 7004],
    ['Wind Strike', null],
  ]);
  expect(readAutocast(openContent(files))).toBeNull();
});
