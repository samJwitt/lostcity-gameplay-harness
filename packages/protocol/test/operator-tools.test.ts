import { describe, expect, it } from 'vitest';
import { operatorToolSchemas, operatorTools, parseOperatorCall } from '../src/index.ts';

/** Every object in a strict schema must be closed and require all its properties. */
function looseObjects(schema: unknown, path = '$'): string[] {
  if (Array.isArray(schema)) return schema.flatMap((s, i) => looseObjects(s, `${path}[${i}]`));
  if (typeof schema !== 'object' || schema === null) return [];
  const s = schema as Record<string, unknown>;
  const bad: string[] = [];
  if (s['type'] === 'object') {
    const keys = Object.keys(s['properties'] ?? {}).sort();
    const required = [...((s['required'] as string[]) ?? [])].sort();
    if (s['additionalProperties'] !== false || keys.join() !== required.join()) bad.push(path);
  }
  return [...bad, ...Object.entries(s).flatMap(([k, v]) => looseObjects(v, `${path}.${k}`))];
}

describe('operator tools', () => {
  it('stays below 30 tools, with unique names', () => {
    expect(operatorTools.length).toBeLessThan(30);
    expect(new Set(operatorTools.map((t) => t.name)).size).toBe(operatorTools.length);
  });

  it('gives gufo strict schemas, each starting with "why"', () => {
    for (const { function: f } of operatorToolSchemas()) {
      expect(f.strict).toBe(true);
      expect(looseObjects(f.parameters), f.name).toEqual([]);
      const { properties } = f.parameters as { properties: object };
      expect(Object.keys(properties)[0]).toBe('why');
    }
  });

  it('accepts a valid call', () => {
    expect(parseOperatorCall('choose', '{"why":"Start the quest","option":1}')).toEqual({
      ok: true,
      name: 'choose',
      args: { why: 'Start the quest', option: 1, only_if: null },
    });
  });

  it.each([
    ['trade', '{}', 'unknown tool'],
    ['choose', '{"why":"x","option":', 'not valid JSON'],
    ['choose', '{"why":"x"}', 'option'],
    ['choose', '{"why":"x","option":99}', 'option'],
    ['choose', '{"why":"x","option":1,"extra":true}', 'extra'],
  ])('refuses %s %s', (name, args, reason) => {
    const result = parseOperatorCall(name, args);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(reason);
  });
});
