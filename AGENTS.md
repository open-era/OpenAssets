# OpenAssets agent guide

- **Find and fetch**: `node tools/assets.mjs find "red potion" --json`, then `node tools/assets.mjs fetch <pack/item> --out <folder>`.
- **The catalogue** is one file per pack: `catalog/<pack>.json`, one asset per line. Never commit a file that lists every pack: several agents work here at once, and shared lists conflict.
- **Add or change packs**: pull, edit only your packs, run `node tools/catalog.mjs check`, commit only your files, then `git pull --rebase` and push. A full local `catalog.json` is turned into pack files with `node tools/catalog.mjs split`; only packs that changed are written.
- **Names, keywords and categories**: after adding packs, run `node tools/enrich.mjs <pack>... [--prompts <dir>]` (only those packs are written, a second run changes nothing; hand decisions go in `tools/enrich/packs.json`, categories in `catalog/_taxonomy.json`), then `node tools/catalog.mjs check`.
- **Media never goes into Git.** GitHub blocks files over 100 MB and advises repositories under 1 GB. The files are served from openvfx.ai.
- **Tests**: `npm test`, offline.
- Making images: [docs/image-generation.md](docs/image-generation.md).
- **Maintainers**: how this repository, the website and the server fit together is in `MAP.md` of the private `OpenVFX-site` repository. Nothing is uploaded by hand: a push here goes live by itself.
