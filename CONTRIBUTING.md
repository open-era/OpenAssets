# Contributing to OpenAssets

OpenAssets maintains the public catalog, pack guides and command-line tool for [Ant Games](https://antgames.ai/) art, 3D models and audio. You can work on OpenAssets with just this checkout and Node.js 22 or newer.

## Catalog issues and requests

[Open an issue](https://github.com/open-era/OpenAssets/issues/new) to report a broken download, checksum mismatch, missing preview or incorrect label. Include the full asset ID, such as `casual-models/fox`. For asset requests, describe the genre, type and style you need. You can also share a link to a game you made with OpenAssets.

## Changing the catalogue

Each pack is one file, `catalog/<pack>.json`, with one asset per line. No file in Git lists all the packs, so changes to different packs never conflict. Fields that follow from the pack or the ID (genre, type, URL, page, licence) are left out, and `tools/catalog.mjs` fills them in. Check a change with `node tools/catalog.mjs check`.

`catalog.json`, `index.json` and `registry/` are local builds and are not in Git: `node tools/catalog.mjs join` and `node tools/keywords.mjs` make them. The [visual library](https://openvfx.ai/assets/) builds its own copies from the pack files.

## CLI changes

The [CLI](tools/assets.mjs) is [MIT licensed](tools/LICENSE). Include tests for changes and run `npm test` offline before opening a pull request. Keep downloaded media, game code, effects runtimes and website source outside this repository.

## Optional credit

The assets are [CC0 1.0 Universal](LICENSE.txt). Credit is optional, including for commercial use. To link back to OpenAssets, copy this badge into your project's README.

```markdown
[![Assets from OpenAssets](https://img.shields.io/badge/Assets-OpenAssets%20CC0-22c55e.svg)](https://github.com/open-era/OpenAssets)
```
