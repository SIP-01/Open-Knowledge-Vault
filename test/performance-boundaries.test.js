import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const serviceWorkerSource = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const staticImports = appSource.split(/\r?\n/).filter((line) => line.trimStart().startsWith('import '));

test('optional discovery and network features stay out of the initial static module graph', () => {
  for (const moduleName of ['blossom', 'discovery', 'nostr-import']) {
    assert.equal(
      staticImports.some((line) => line.includes(`./${moduleName}.js`)),
      false,
      moduleName + '.js should load only when its feature is used'
    );
    assert.equal(
      appSource.includes(`import('./${moduleName}.js')`),
      true,
      moduleName + '.js should be available through a lazy import'
    );
    assert.equal(
      serviceWorkerSource.includes(`'/${moduleName}.js'`) || serviceWorkerSource.includes(`"/${moduleName}.js"`),
      false,
      moduleName + '.js should not be downloaded during offline shell installation'
    );
  }
});

const indexSource = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');


test('network onboarding exposes editable free Blossom starters and relay discovery routes', () => {
  for (const value of [
    'https://blossom.nostr.build',
    'https://blossom.oslim.dev',
    'https://blossom.nodana.app',
    'https://blossomservers.com/',
    'https://nsite.lol/sites?sort=name',
    'https://nostrmap.com/find/',
    'https://lnvps.net/apps',
    'id="addBlossomStarters"',
    'id="checkBlossomServers"',
    'id="clearBlossomServers"',
    'id="discoverBlossomServers"',
    'id="addStarterWriteRelays"',
  ]) {
    assert.ok(indexSource.includes(value), `Expected onboarding UI to contain ${value}`);
  }
});

test('brand home link does not override its visible accessible name', () => {
  const brandAnchor = indexSource.match(/<a class="brand"[^>]*>/)?.[0] || '';
  assert.notEqual(brandAnchor, '', 'the branded home link should exist');
  assert.doesNotMatch(brandAnchor, /\baria-label=/, 'the visible brand and accessible name should stay in sync');
});
