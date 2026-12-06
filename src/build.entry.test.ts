import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('keeps the manifest entry out of the import graph of asynchronously loaded pages', () => {
  const { js } = JSON.parse(readFileSync('manifest.json', 'utf8'));
  const entry = new URL(js, 'https://tt.test/');
  expect(entry.searchParams.get('ver')).toBeTruthy();
  // A relative import of index.js resolves to a different module from index.js?ver=… in TT.
  const importsEntry = /\b(?:from\s*|import\s*(?:\(\s*)?)["']\.\/index\.js(?:[?#][^"']*)?["']/;
  const consumers = readdirSync('dist').filter(file => file.endsWith('.chunk.js'));
  expect(consumers.filter(file => importsEntry.test(readFileSync(join('dist', file), 'utf8')))).toEqual([]);
});
