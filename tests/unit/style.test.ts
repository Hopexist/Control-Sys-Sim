import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('uses only CSS variables that the stylesheet defines', () => {
  const css = readFileSync('src/style.css', 'utf8');
  const code = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts')).map((f) => readFileSync(`src/${f}`, 'utf8')).join('');
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = [...css.matchAll(/var\((--[\w-]+)/g), ...code.matchAll(/'(--pen-[\w-]+)'/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(20);
  expect([...new Set(used)].filter((v) => !defined.has(v) && v !== '--fill')).toEqual([]);
});
