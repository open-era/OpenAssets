# OpenAssets

Browse **over 110,000 CC0 game assets in more than 1,500 packs** on [OpenVFX Assets](https://openvfx.ai/assets/) (dedicated to the public domain by Ant Games). Find 3D models, sprites, backgrounds, icons, portraits, textures, music and sound effects by genre and type.

> **Deprecation notice:** `https://openassets.antgames.ai/` is deprecated and now redirects to [https://openvfx.ai/assets/](https://openvfx.ai/assets/). Please update bookmarks, agent guides, and integrations to `https://openvfx.ai/assets/`. Existing `files/` and `previews/` CDN asset URLs remain supported for backward compatibility.

[Visual library](https://openvfx.ai/assets/) · [Pack index](https://openvfx.ai/assets/index.json) · [Pack files](catalog) · [Agent guide](llms.txt) · [CC0 1.0](LICENSE.txt)

<a href="https://openvfx.ai/assets/?q=sci-fi-backgrounds"><img height="118" src="https://openassets.antgames.ai/previews/sci-fi-backgrounds/ringed-planet.webp" alt="Ringed planet"></a>
<a href="https://openvfx.ai/assets/?q=fantasy-sprites"><img height="118" src="https://openassets.antgames.ai/previews/fantasy-sprites/frost-stag.webp" alt="Frost stag"></a>
<a href="https://openvfx.ai/assets/?q=casual-models"><img height="118" src="https://openassets.antgames.ai/previews/casual-models/fox.webp" alt="Fox"></a>

## Search and download

With Node.js 22 or newer you can search offline. Cloning gets you the catalog, guides and command-line tool. Only `fetch` downloads media from Ant Games. No package installation or API key is required.

```sh
git clone https://github.com/open-era/OpenAssets.git
cd OpenAssets
node tools/assets.mjs packs --genre fantasy --json
node tools/assets.mjs search fox --genre casual --type model --max-triangles 20000 --limit 3 --json
node tools/assets.mjs search stag --type sprite --transparent --json
node tools/assets.mjs show casual-models/fox --json
node tools/assets.mjs fetch casual-models/fox fantasy-sprites/frost-stag --out my-game/assets
```

The tool checks the size and SHA-256 digest of each download, reuses matching files and refuses to replace a different file. Paths are relative to the directory where you run the command. See `node tools/assets.mjs --help` for category (`--category characters --subcategory monsters`), style, format, size, duration and decoder filters; the categories are in [catalog/_taxonomy.json](catalog/_taxonomy.json). Run `npm test` to check the catalog and CLI offline.

For web access, browse [https://openvfx.ai/assets/](https://openvfx.ai/assets/) or choose a collection in the [small index](https://openvfx.ai/assets/index.json) and follow its `manifest` URL. Each entry has a stable ID, dimensions or technical details, a download URL, a SHA-256 checksum and its license.

## Companion projects

- [OpenGames](https://opengames.antgames.ai/) is the 2D and 3D browser game engine. [Get the engine on GitHub](https://github.com/open-era/OpenGames). With both repositories side by side, run `node tools/assets.mjs fetch casual-models/fox --out games/<slug>/assets` from OpenGames. Replace `<slug>` with your game folder name.
- [OpenVFX](https://openvfx.ai/) provides reusable TypeScript visual effects for browser games. [Browse the effects catalog on GitHub](https://github.com/open-era/OpenVFX).

## Browse by genre and type

```sh
node tools/assets.mjs packs                              # every pack, with its genre, type and file count
node tools/assets.mjs packs --genre fantasy --type sprite
```

Each pack is one file, [`catalog/<pack>.json`](catalog), with one asset per line. The [web library](https://openvfx.ai/assets/) has previews and filters.

## Licenses

Ant Games dedicates every asset in this catalog to the public domain under [CC0 1.0 Universal](LICENSE.txt). You can use, modify and redistribute the files, including commercially, without giving credit. See the [Ant Games dedication](NOTICE.txt) and [CC0 summary](https://creativecommons.org/publicdomain/zero/1.0/).

The command-line tool keeps its [MIT license](tools/LICENSE).
