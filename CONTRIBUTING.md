# Contributing to OpenAssets

OpenAssets maintains the public catalog, pack guides and command-line tool for [Ant Games](https://antgames.ai/) art, 3D models and audio. You can work on OpenAssets with just this checkout and Node.js 22 or newer.

## Catalog issues and requests

[Open an issue](https://github.com/open-era/OpenAssets/issues/new) to report a broken download, checksum mismatch, missing preview or incorrect label. Include the full asset ID, such as `casual-models/fox`. For asset requests, describe the genre, type and style you need. You can also share a link to a game you made with OpenAssets.

## Changing the catalogue

Each pack is one file, `catalog/<pack>.json`, with one asset per line. No file in Git lists all the packs, so changes to different packs never conflict. Fields that follow from the pack or the ID (genre, type, URL, page, licence) are left out, and `tools/catalog.mjs` fills them in. Every pack has a `title`, `slug`, `category` and `subcategory` from [catalog/_taxonomy.json](catalog/_taxonomy.json), 8 to 20 `keywords` and a factual `description`; every asset has a clean `name`, a `description` of what the file shows, 4 to 14 lowercase `tags`, and `group`, `groupName`, `part` and `order` when it is one frame, map or view of a set.

Optional pack-level fields `publicationStatus` (`pending`, `ready`, or `published`) and `metadataVersion` (positive integer) track rollout readiness without breaking existing packs. Use `publicationStatus: "pending"` when registering verified local metadata whose remote media or preview verification is still queued so downstream production publishers exclude it cleanly until verified.

`node tools/enrich.mjs <pack>...` fills missing text from file names, metadata and, with `--prompts <dir>`, generation prompts; it never replaces text that is already good and never strips or overwrites existing `preview` URLs or `modelFacts`. Pack-level hand decisions go in `tools/enrich/packs.json`. No production codes (`w14`, `hme`, `f01`) in names or tags, and no brand names.

`catalog.json`, `index.json` and `registry/` are local builds and are not in Git: `node tools/catalog.mjs join` and `node tools/keywords.mjs` make them. The [visual library](https://openvfx.ai/assets/) builds its own copies from the pack files.

## Validated ingestion pipeline

1. **Mandatory format policy (fail-closed).** Every asset format entering the catalog or ingestion pipeline must declare its complete policy in [tools/lib/asset-policy.mjs](tools/lib/asset-policy.mjs) (`ASSET_FORMAT_POLICY`), including category, visual/preview/thumbnail/high-res/modelFacts rules, alpha support, sitemap eligibility and allowed asset types. Undeclared formats fail closed.
2. **Preview and checksum verification.** Every visual format (raster images, `.glb` 3D models, `.hdr` IBLs, `.cube` 3D LUTs) requires valid preview coverage; explicit `preview: null` is forbidden on visual formats, and re-ingestion (`splitCatalog` / `keepCurated` / `enrichCatalog`) always preserves existing verified `preview` URLs. All local and stored files are validated via streaming SHA-256, exact byte length and format magic-byte checks.
3. **Versioned receipts and lifecycle records.** Durable per-pack and per-asset processing records and receipts ([tools/lib/ingestion-lifecycle.mjs](tools/lib/ingestion-lifecycle.mjs)) bind exact per-asset `sha256`, `bytes`, `metadataVersion`, `pipelineVersion` and `previewSha256`. Any drift in checksum, byte length, metadata version or pipeline version automatically invalidates the receipt until re-verified. Local source cleanup (`canCleanupLocalSource` / `safeCleanupOriginals`) is blocked until a valid current-version remote storage receipt and retention window are satisfied.
4. **Offline vs. production validation gates.**
   - Local developer check: `node tools/catalog.mjs check` runs in `--mode offline` and prints `[offline-check: not proof of production publication readiness]`.
   - Production gate: `node tools/catalog.mjs check --mode production` (or `OPENVFX_PRODUCTION_GATE=1`) fails closed unless `--require-receipts`, `--strict-lifecycle`, `--media-root` (or verified `--storage-proof`), and visual preview verification all pass. Pass `--exclude-pending` to validate only publishable packs when pending packs exist.
5. **Completion contract.** An ingestion or catalog task is not complete until its pack passes end-to-end verification (checksums, storage receipts, previews and production gate) or is explicitly recorded as durably queued (`publicationStatus: "pending"` with a durable lifecycle record).

## Concurrency rules

- **Isolated pack files and atomic writes.** Pack files (`catalog/<pack>.json`), lifecycle snapshots and receipts are written via `atomicWriteFileSync` using unique per-PID temporary files and atomic rename so parallel workers never collide.
- **Per-pack exclusive locks.** Multi-worker edits acquire exclusive per-pack lockfiles (`acquirePackLockSync` / `withPackLock`) with PID/owner/timestamp metadata and stale-lock recovery. Workers operating on different packs proceed in parallel with zero contention.
- **Optimistic concurrency.** `writePackFile`, `splitCatalog` and `LifecycleStore` support `expectedPackHash` and `expectedMetadataVersion` checks and reject `metadataVersion` regressions with `ConcurrencyConflictError` instead of silently overwriting newer edits.

## CLI changes

The [CLI](tools/assets.mjs) is [MIT licensed](tools/LICENSE). Include tests for changes and run `npm test` offline before opening a pull request. Keep downloaded media, game code, effects runtimes and website source outside this repository.

## Optional credit

The assets are [CC0 1.0 Universal](LICENSE.txt). Credit is optional, including for commercial use. To link back to OpenAssets, copy this badge into your project's README.

```markdown
[![Assets from OpenAssets](https://img.shields.io/badge/Assets-OpenAssets%20CC0-22c55e.svg)](https://github.com/open-era/OpenAssets)
```
