import {
  get,
  parseCoord,
  type Config,
  type Content,
  type Library,
  type Value,
} from '@harness/knowledge';

const COORD = /^[0-3](_\d+){4}$/;

/** The tables that the game's scripts look things up in. */
export class Tables {
  readonly #rows: ReadonlyMap<string, Config>;
  readonly #library: Library;
  /** How many values an entry of a column has: `table:column`. */
  readonly #widths = new Map<string, number>();
  readonly #tables = new Map<string, string[]>();

  constructor(content: Content, library: Library) {
    this.#library = library;
    this.#rows = content.configs('dbrow');
    for (const [table, { lines }] of content.configs('dbtable')) {
      for (const [k, v] of lines) {
        const [column, ...types] = v.split(',');
        // What is in capitals is about the column, and no type.
        if (k === 'column') {
          this.#widths.set(`${table}:${column}`, types.filter((t) => t !== t.toUpperCase()).length);
        }
      }
    }
    for (const [name, row] of this.#rows) {
      const table = get(row, 'table') ?? '';
      this.#tables.set(table, [...(this.#tables.get(table) ?? []), name]);
    }
  }

  /** All rows of a table, by name. */
  rows = (table: string): string[] => [...(this.#tables.get(table) ?? [])];

  /** The rows that have this value in a column, `table:column`. */
  rowsWith(column: string, value: Value): string[] {
    const wanted = JSON.stringify(value);
    return this.rows(column.split(':')[0]!).filter((row) =>
      this.entries(row, column).some((entry) => entry.some((v) => JSON.stringify(v) === wanted)),
    );
  }

  /** What a row has in a column: there may be several entries, each of one or more values. */
  entries(row: string, column: string): Value[][] {
    const start = `${column.split(':')[1]},`;
    const isText = this.#widths.get(column) === 1;
    return (this.#rows.get(row)?.lines ?? [])
      .filter(([k, v]) => k === 'data' && v.startsWith(start))
      .map(([, v]) => v.slice(start.length))
      .map((v) => (isText ? [v] : v.split(',')).map((text) => this.#read(text)));
  }

  #read(text: string): Value {
    if (/^-?\d+$/.test(text)) return Number(text);
    if (COORD.test(text)) return parseCoord(text);
    if (text === 'null') return null;
    if (text.startsWith('^')) return this.#library.constant(text.slice(1)) ?? null;
    return text;
  }
}
