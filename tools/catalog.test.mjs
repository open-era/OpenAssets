// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const text = name => readFile(new URL(name, root), 'utf8');
const index = JSON.parse(await text('index.json'));
const { assets, ...metadata } = JSON.parse(await text('catalog.json'));
const readme = await text('README.md');
const instructions = await text('llms.txt');

test('the package, catalog and guides point to the public projects', async () => {
  const pkg = JSON.parse(await text('package.json'));
  const organization = 'https://github.com/open-era';
  assert.equal(index.repository, organization + '/OpenAssets');
  assert.equal(index.library, 'https://openvfx.ai/assets/');
  assert.equal(index.deprecatedLibrary, 'https://openassets.antgames.ai/');
  assert.equal(index.mediaBase, 'https://openassets.antgames.ai/');
  assert.equal(index.catalog, index.library + 'catalog.json');
  assert.equal(index.instructions, index.library + 'llms.txt');
  assert.equal(pkg.homepage, index.library);
  assert.equal(pkg.repository, index.repository + '.git');
  assert.ok((await text('CONTRIBUTING.md')).includes(`](${index.repository})`));
  for (const doc of [readme, instructions]) {
    assert.ok(doc.includes('git clone ' + pkg.repository));
    assert.ok(doc.includes(index.library));
    assert.ok(doc.includes(index.deprecatedLibrary) && /deprecated/i.test(doc));
  }

  const companions = { OpenGames: 'https://opengames.antgames.ai/', OpenVFX: 'https://openvfx.ai/' };
  for (const [name, site] of Object.entries(companions)) {
    assert.ok(readme.includes(`[${name}](${site})`));
    for (const doc of [readme, instructions]) assert.ok(doc.includes(`${organization}/${name}`));
  }
});

test('the asset dedication and CLI license are linked separately', async () => {
  const notice = await text('NOTICE.txt');
  assert.deepEqual(Object.keys(index.licenses), ['cc0-1.0']);
  const terms = index.licenses['cc0-1.0'];
  assert.equal(terms.spdx, 'CC0-1.0');
  assert.equal(terms.url, 'https://creativecommons.org/publicdomain/zero/1.0/');
  assert.equal(terms.notice, index.repository + '/blob/main/NOTICE.txt');
  assert.equal(terms.attributionRequired, false);
  for (const right of ['personalUse', 'commercialUse', 'modification', 'standaloneRedistribution', 'standaloneResale']) {
    assert.equal(terms[right], true, right);
  }
  for (const doc of [await text('LICENSE.txt'), notice, readme, instructions]) {
    assert.ok(doc.includes('CC0 1.0 Universal'));
  }
  assert.ok(notice.includes(terms.legalcode));
  assert.ok(notice.includes(index.library + 'license.txt'));
  assert.ok(readme.includes('](NOTICE.txt)') && readme.includes('](tools/LICENSE)'));
  assert.match(await text('tools/LICENSE'), /^MIT License/);
});

test('the index and catalog agree and each file appears only once', () => {
  assert.deepEqual(index, metadata);
  assert.equal(index.count, assets.length);
  assert.equal(index.collections.reduce((sum, pack) => sum + pack.count, 0), index.count);
  assert.equal(new Set(index.collections.map(pack => pack.id)).size, index.collections.length);
  // Names can repeat across art styles and formats. IDs and file contents must be unique.
  for (const key of ['id', 'url', 'sha256']) {
    const seen = new Map();
    for (const asset of assets) {
      const previous = seen.get(asset[key]);
      assert.equal(previous, undefined, `Duplicate ${key} for ${previous} and ${asset.id}`);
      seen.set(asset[key], asset.id);
    }
  }
});

test('each pack has one guide, manifest and download row per asset', async () => {
  const guides = await readdir(new URL('packs/', root));
  assert.deepEqual(guides.sort(), index.collections.map(pack => pack.id + '.md').sort());
  const byPack = Object.groupBy(assets, asset => asset.id.split('/')[0]);

  for (const pack of index.collections) {
    const rows = byPack[pack.id];
    assert.equal(rows?.length, pack.count, pack.id);
    assert.equal(pack.url, index.library + pack.id + '/');
    assert.equal(pack.manifest, pack.url + 'index.json');
    assert.deepEqual(pack.licenseIds, ['cc0-1.0']);
    assert.deepEqual(pack.formats, [...new Set(rows.map(asset => asset.format))]);
    const guide = await text('packs/' + pack.id + '.md');
    assert.ok(guide.includes('[CC0 1.0 Universal](../LICENSE.txt)'));
    assert.ok(guide.includes(pack.manifest));
    assert.equal(readme.split('](packs/' + pack.id + '.md)').length - 1, 1, pack.id);
    assert.equal(instructions.split(pack.manifest).length - 1, 1, pack.id);

    const downloads = guide.split('\n').filter(line => line.startsWith('| ['));
    assert.equal(downloads.length, rows.length, pack.id);
    for (const [i, asset] of rows.entries()) {
      assert.ok(downloads[i].includes(`[${asset.name}](${asset.url})`), asset.id);
      assert.ok(downloads[i].includes('`' + asset.id + '`'), asset.id);
      assert.match(asset.id, /^[a-z0-9-]+\/[a-z0-9-]+$/);
      assert.equal(asset.genre, pack.genre);
      assert.equal(asset.type, pack.type);
      const allowedUrls = [
        `${index.mediaBase}files/${asset.id}.${asset.format}`,
        `${index.library}files/${asset.id}.${asset.format}`,
      ];
      assert.ok(allowedUrls.includes(asset.url), asset.id);
      assert.equal(asset.page, pack.url + '#' + asset.id.split('/')[1]);
      if (asset.preview && asset.preview !== asset.url) {
        const allowedPreviews = [
          index.mediaBase + 'previews/' + asset.id + '.webp',
          index.library + 'previews/' + asset.id + '.webp',
        ];
        assert.ok(allowedPreviews.includes(asset.preview), asset.id);
      }
      assert.ok(Number.isSafeInteger(asset.bytes) && asset.bytes > 0, asset.id);
      assert.match(asset.sha256, /^[a-f0-9]{64}$/);
      assert.ok(pack.licenseIds.includes(asset.licenseId));
      assert.equal(asset.license, index.licenses[asset.licenseId].url);
      assert.equal(asset.licenseName, index.licenses[asset.licenseId].name);
    }
  }
});
