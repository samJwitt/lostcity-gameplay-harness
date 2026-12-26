import { describe, expect, it } from 'vitest';
import { journalText, Library, pagesOf, parseGuide, type Host, type Value } from '../src/index.ts';

const library = (text: string, constants = '') =>
  new Library({
    files: (kind: string) =>
      [
        { file: `x.${kind}`, text: (kind === 'rs2' ? text : constants).replace(/^ +/gm, '') },
      ] as never,
  });

function run(text: string, script: string, args: Value[] = [], vars: Record<string, Value> = {}) {
  const calls: string[] = [];
  const host: Host = {
    get: (name) => vars[name] ?? 0,
    set: (name, value) => void (vars[name] = value),
    command(name, given) {
      if (given.length === 0) return undefined;
      calls.push(`${name}(${given.join(', ')})`);
      return name === 'inv_total' ? 2 : 0;
    },
  };
  const running = library(text, '^most = 3\n^word = "yes" // a note').run(script, args, host);
  let step = running.next();
  while (!step.done) step = running.next(0);
  return { values: step.value, vars, calls };
}

describe('scripts of the game', () => {
  it('run with their own arithmetic, conditions and procedures', () => {
    const text = `
      [proc,add](int $a, int $b)(int)
      return(calc($a * 2 + $b));
      [proc,main]
      def_int $n = ~add(3, 4);
      if ($n = 10 & inv_total(inv, egg) >= 2) { %done = ^word; } else { %done = 0; }
      while ($n > ^most) { $n = calc($n - 1); }
      return($n);`;
    const { values, vars } = run(text, 'proc,main');
    expect(values).toEqual([3]);
    expect(vars['done']).toBe('yes');
  });

  it('switch, fill in texts and go on at labels', () => {
    const text = `
      [opnpc1,cook]
      switch_int (%cook) {
        case 0, 1 : @greet("Bob");
        case default : mes("Go away.");
      }
      [label,greet](string $name)
      mes("Hello <$name>!");`;
    expect(run(text, 'opnpc1,cook').calls).toEqual(['mes(Hello Bob!)']);
    expect(run(text, 'opnpc1,cook', [], { cook: 5 }).calls).toEqual(['mes(Go away.)']);
  });

  it('take texts apart at a letter', () => {
    const text = `
      [proc,main]
      def_string $name = "Annas' print";
      return(substring($name, 0, calc(string_indexof_char($name, ' ') - 2)));`;
    expect(run(text, 'proc,main').values).toEqual(['Anna']);
  });

  it('do not go on for ever', () => {
    expect(() => run('[proc,x]\nwhile (1 = 1) { mes("a"); }', 'proc,x')).toThrow('does not end');
  });

  it('write the journal for any stage', () => {
    const text = `
      [if_button,questlist:cook]
      def_string $text = "";
      if (%cook = 1) { $text = "@dbl@I should find|@dre@an egg."; }
      ~quest_journal("Cook", $text);`;
    const at = (n: number) =>
      journalText(
        library(text),
        'cook',
        () => n,
        () => 0,
      );
    expect(at(1)).toBe('I should find an egg.');
  });

  it('write each page of a journal that looks at single bits', () => {
    const has = (n: number, text: string) =>
      `if (testbit(%seen, ${n}) = 1) { $text = append($text, "${text}"); }`;
    const journal = library(`
      [if_button,questlist:cook]
      def_string $text = "I looked.";
      ${has(3, ' An egg.')} else { ${has(7, ' No hen.')} }
      ~quest_journal("Cook", $text);`);
    const none = () => 0;
    const pages = pagesOf((bit) => journalText(journal, 'cook', none, none, bit));
    expect(new Set(pages)).toEqual(
      new Set(['I looked.', 'I looked. An egg.', 'I looked. No hen.']),
    );
  });
});

describe('guides in files', () => {
  const text = 'id: a\nname: A\nrequires: {}\nminutes: 5\nsteps:\n';
  it('are read', () => {
    const step = "  - { id: go, when: { stage: 0 }, do: { go: true, at: '1,2,0' } }";
    expect(parseGuide(text + step, 'a.yaml').steps[0]!.do).toEqual([
      { go: true, at: { x: 1, z: 2, level: 0 } },
    ]);
    expect(() => parseGuide(text + step, 'b.yaml')).toThrow('its name should be too');
  });
  it('take in the steps that several of them have in common, with more conditions', () => {
    const parts = { inn: "- { id: beer, when: { lacks: [Beer] }, do: { talk: 'Barman' } }" };
    const step = '  - { part: inn, when: { stage: 2, lacks: [Wine] } }';
    const read = (name: string) => parts[name as 'inn'];
    expect(parseGuide(text + step, 'a.yaml', read).steps).toMatchObject([
      { id: 'beer', when: { stage: 2, lacks: ['Wine', 'Beer'] } },
    ]);
    expect(() => parseGuide(text + step, 'a.yaml')).toThrow('there is no part inn');
  });
  it('say where they are wrong', () => {
    const step = '  - { id: go, when: { stage: 0 }, do: { fly: true } }';
    expect(() => parseGuide(text + step, 'a.yaml')).toThrow(/a\.yaml: steps\.0/);
  });
});
