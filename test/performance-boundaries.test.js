import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const serviceWorkerSource = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

test('optional discovery and network features stay out of the initial static module graph', () => {
  for (const moduleName of ['blossom', 'discovery', 'nostr-import']) {
    assert.doesNotMatch(
      appSource,
      new RegExp("^\\\\s*import\\\\s+.*['\\\"]\\\\./" + moduleName + "\\\\.js['\\\"]", 'm'),
      moduleName + '.js should load only when its feature is used'
    );
    assert.match(
      appSource,
      new RegExp("import\\\\(['\\\"]\\\\./" + moduleName + "\\\\.js['\\\"]\\\\)"),
      moduleName + '.js should be available through a lazy import'
    );
    assert.doesNotMatch(
      serviceWorkerSource,
      new RegExp("['\\\"]/" + moduleName + "\\\\.js['\\\"]"),
      moduleName + '.js should not be downloaded during offline shell installation'
    );
  }
});
