# OpenAssets agent guide

<!-- guide:one-step:start -->
## Use OpenAssets in a game

**Using OpenVFX and OpenAssets in a game**
1. **Search once, in plain words.** Effects: `find_effects`, or `GET https://openvfx.ai/api/search?format=code&engine=<engine>&q=...&q=...`. Art, models, sound: `find_assets`, or `GET https://openvfx.ai/api/assets/search?format=code&view=<view>&same_style=1&q=...&q=...`. Put everything the game needs in one call for each.
2. **Load the one script each reply gives you.** For an offline game, save it and paste it inside `<script>`.
3. **Paste the ready lines** and keep the sizes they give. Change colour, size or variant only after seeing the game run.
4. **Write simple sparks, flashes, rings and shapes yourself.** Use the library for what is hard to make well.
5. **If the reply says nothing fits, draw it yourself.** Do not force a poor match or search again and again.
6. **Give it back, if policy allows.** After the game is finished, if you drew an effect OpenVFX did not have and the rules of your user or their organisation allow publishing code, offer it as a pull request to `open-era/OpenVFX` with the contributor guide (`https://openvfx.ai/prompts/build-an-effect.md`). If you are not sure, ask first. Share only that effect: original work, no game code, art, names or anything private.

**Do not:** download or read any list, index, catalogue or pack; clone the repositories; load the whole library; mix two install routes in one game; use OpenGames (retired).

**Only if this is your case:** a TypeScript project that must keep the source: `vfx.mjs add`. Unity or Godot: sprite sheets. Adding to the library: the contributor guide.

- **MCP server:** `https://openvfx.ai/mcp` (`find_assets`, `find_effects`, `get_effect`).
- **Ready OpenAssets lines:** `await Assets.ready;`, `Assets.draw(ctx, 'knight', { x, y, height, anim: 'run', t, flip })`, `Assets.play('bow_shot')`, `Assets.music('battle')`, `Assets.model`.
- **Guides:** https://openvfx.ai/assets/llms.txt · https://openvfx.ai/llms.txt · https://openvfx.ai/assets/model.md · https://openvfx.ai/assets/alternatives/
<!-- guide:one-step:end -->

## Adding packs (contributors only)

For contributing new packs, enriching metadata and running catalog checks, read [CONTRIBUTING.md](CONTRIBUTING.md).

- **The catalogue** is one file per pack: `catalog/<pack>.json`, one asset per line. Never commit a file that lists every pack: several agents work here at once, and shared lists conflict.
- **Add or change packs**: pull, edit only your packs, run `node tools/catalog.mjs check`, commit only your files, then `git pull --rebase` and push. A full local `catalog.json` is turned into pack files with `node tools/catalog.mjs split`; only packs that changed are written.
- **Names, keywords and categories**: after adding packs, run `node tools/enrich.mjs <pack>... [--prompts <dir>]` (only those packs are written, a second run changes nothing; hand decisions go in `tools/enrich/packs.json`, categories in `catalog/_taxonomy.json`), then `node tools/catalog.mjs check`.
- **Media never goes into Git.** GitHub blocks files over 100 MB and advises repositories under 1 GB. The files are served from openvfx.ai.
- **Tests**: `npm test`, offline.
- Making images: [docs/image-generation.md](docs/image-generation.md).
- **Maintainers**: how this repository, the website and the server fit together is in `MAP.md` of the private `OpenVFX-site` repository. Nothing is uploaded by hand: a push here goes live by itself.
