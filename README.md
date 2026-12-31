# OpenAssets

**CC0 1.0 game assets dedicated to the public domain by Ant Games** — sprites, animated character cycles, plain GLB 2.0 3D models (no Draco decoder needed), backgrounds, icons, portraits, textures, `.cube` 3D LUTs, `.hdr` IBL environment maps, UI, music and sound effects, with live published packs hosted on [OpenVFX](https://openvfx.ai/assets/).

> **Source catalog vs. live published inventory:** This repository's source catalog (`catalog/*.json`) currently holds **3,697 packs** and **226,583 assets** (counted dynamically from `catalog/*.json` via `node tools/catalog.mjs check` or `node tools/assets.mjs status`). Live published availability on [https://openvfx.ai/assets/](https://openvfx.ai/assets/) is tracked independently of source commits — not every source pack in `catalog/*.json` is guaranteed live for download until upload and publication verification complete. Contributors can compare source records against a published manifest with `node tools/assets.mjs status --published-index <file|url>`.

[Browse visually](https://openvfx.ai/assets/) · [Agent guide](https://openvfx.ai/assets/llms.txt) · [3D Assets.model API](https://openvfx.ai/assets/model/) · [Other formats](https://openvfx.ai/assets/alternatives/) · [CC0 1.0](LICENSE.txt)

<a href="https://openvfx.ai/assets/"><img height="118" src="https://openvfx.ai/assets/previews/sci-fi-backgrounds/ringed-planet.webp" alt="Ringed planet"></a>
<a href="https://openvfx.ai/assets/"><img height="118" src="https://openvfx.ai/assets/previews/fantasy-sprites/frost-stag.webp" alt="Frost stag"></a>
<a href="https://openvfx.ai/assets/"><img height="118" src="https://openvfx.ai/assets/previews/casual-models/fox.webp" alt="Fox"></a>

## Use in a game

<!-- guide:one-step:start -->
**Using OpenVFX and OpenAssets in a game**
1. **Search once, in plain words.** Effects: `find_effects`, or `GET https://openvfx.ai/api/search?format=code&engine=<engine>&q=...&q=...`. Art, models, sound: `find_assets`, or `GET https://openvfx.ai/api/assets/search?format=code&view=<view>&same_style=1&q=...&q=...`. Put everything the game needs in one call for each.
2. **Load the one script each reply gives you.** For an offline game, save it and paste it inside `<script>`.
3. **Paste the ready lines** and keep the sizes they give. Change colour, size or variant only after seeing the game run.
4. **Write simple sparks, flashes, rings and shapes yourself.** Use the library for what is hard to make well.
5. **If the reply says nothing fits, draw it yourself.** Do not force a poor match or search again and again.
6. **Give it back, if policy allows.** After the game is finished, if you drew an effect OpenVFX did not have and the rules of your user or their organisation allow publishing code, offer it as a pull request to `open-era/OpenVFX` with the contributor guide (`https://openvfx.ai/prompts/build-an-effect.md`). If you are not sure, ask first. Share only that effect: original work, no game code, art, names or anything private.

**Do not:** download or read any list, index, catalogue or pack; clone the repositories; load the whole library; mix two install routes in one game; use OpenGames (retired).

**Only if this is your case:** a TypeScript project that must keep the source: `vfx.mjs add`. Unity or Godot: sprite sheets. Adding to the library: the contributor guide.

### Quick example (OpenAssets)

- **MCP server (`https://openvfx.ai/mcp`, no sign-in):** call `find_assets` once with all needed art, models and audio (`view=side|top-down|isometric|front|3d`, `same_style: true`).
- **HTTP:**
  ```sh
  curl -sS --retry 3 --retry-all-errors "https://openvfx.ai/api/assets/search?format=code&view=side&same_style=1&q=knight+hero&q=goblin+enemy&q=bow+shot+sound&q=battle+music"
  ```
- **Load the returned `/api/assets/bundle?...&format=js` script** (or inline it inside `<script>` for offline `file://` games) and paste the ready lines:
  - `await Assets.ready;` once before drawing (audio unlocks on first click/key)
  - `Assets.draw(ctx, 'knight', { x, y, height, anim: 'run', t, flip })`
  - `Assets.play('bow_shot')`, `Assets.music('battle')`
  - 3D models (plain GLB 2.0, no Draco decoder needed): `Assets.model(THREE, 'knight', { height: 1.8, anim: 'idle' })` — see [Assets.model API](https://openvfx.ai/assets/model.md)
- **Other download formats** (`format=zip`, `format=json`, `format=preview`, single files): [Alternative formats](https://openvfx.ai/assets/alternatives/)
<!-- guide:one-step:end -->

## Results

An AI coding agent built the same two games with and without OpenAssets and OpenVFX (used together).
With them, builds took 61–66% less time, cost 35–40% less and needed 42–54% less code, averaged per game.
A small test, with its limits stated: [openvfx.ai/results](https://openvfx.ai/results/)

## Companion project

- [OpenVFX](https://openvfx.ai/) provides zlib-licensed 2D and 3D visual effects for browser games ([GitHub](https://github.com/open-era/OpenVFX) · [llms.txt](https://openvfx.ai/llms.txt)).

## Contributing & adding packs

For adding or updating packs, catalog checks and the offline repository CLI, read [CONTRIBUTING.md](CONTRIBUTING.md).

## Licenses

Ant Games dedicates every asset in this catalog to the public domain under [CC0 1.0 Universal](LICENSE.txt). You can use, modify and redistribute the files, including commercially, without giving credit. See the [Ant Games dedication](NOTICE.txt) and [CC0 summary](https://creativecommons.org/publicdomain/zero/1.0/).

The command-line tool keeps its [MIT license](tools/LICENSE).
