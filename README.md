# OpenAssets

Browse **29,625 CC0 game assets in 335 packs** on [OpenVFX Assets](https://openvfx.ai/assets/) (dedicated to the public domain by Ant Games). Find 3D models, sprites, backgrounds, icons, portraits, textures, music and sound effects by genre and type.

> **Deprecation notice:** `https://openassets.antgames.ai/` is deprecated and now redirects to [https://openvfx.ai/assets/](https://openvfx.ai/assets/). Please update bookmarks, agent guides, and integrations to `https://openvfx.ai/assets/`. Existing `files/` and `previews/` CDN asset URLs remain supported for backward compatibility.

[Visual library](https://openvfx.ai/assets/) · [Pack index](index.json) · [Full catalog](catalog.json) · [Agent guide](llms.txt) · [CC0 1.0](LICENSE.txt)

<a href="packs/sci-fi-backgrounds.md"><img height="118" src="https://openassets.antgames.ai/previews/sci-fi-backgrounds/ringed-planet.webp" alt="Ringed planet"></a>
<a href="packs/fantasy-sprites.md"><img height="118" src="https://openassets.antgames.ai/previews/fantasy-sprites/frost-stag.webp" alt="Frost stag"></a>
<a href="packs/casual-models.md"><img height="118" src="https://openassets.antgames.ai/previews/casual-models/fox.webp" alt="Fox"></a>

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

The tool checks the size and SHA-256 digest of each download, reuses matching files and refuses to replace a different file. Paths are relative to the directory where you run the command. See `node tools/assets.mjs --help` for format, size, duration and decoder filters. Run `npm test` to check the catalog and CLI offline.

For web access, browse [https://openvfx.ai/assets/](https://openvfx.ai/assets/) or choose a collection in the [small index](https://openvfx.ai/assets/index.json) and follow its `manifest` URL. Each entry has a stable ID, dimensions or technical details, a download URL, a SHA-256 checksum and its license.

## Companion projects

- [OpenGames](https://opengames.antgames.ai/) is the 2D and 3D browser game engine. [Get the engine on GitHub](https://github.com/open-era/OpenGames). With both repositories side by side, run `node tools/assets.mjs fetch casual-models/fox --out games/<slug>/assets` from OpenGames. Replace `<slug>` with your game folder name.
- [OpenVFX](https://openvfx.ai/) provides reusable TypeScript visual effects for browser games. [Browse the effects catalog on GitHub](https://github.com/open-era/OpenVFX).

## Browse by genre and type

| Genre | Asset type | Files | Manifest |
| --- | --- | ---: | --- |
| Adventure | [3D models](packs/adventure-models.md) | 8 | [JSON](https://openvfx.ai/assets/adventure-models/index.json) |
| Adventure | [Backgrounds](packs/adventure-backgrounds.md) | 14 | [JSON](https://openvfx.ai/assets/adventure-backgrounds/index.json) |
| Adventure | [Icons](packs/adventure-icons.md) | 25 | [JSON](https://openvfx.ai/assets/adventure-icons/index.json) |
| Adventure | [Music](packs/adventure-music.md) | 12 | [JSON](https://openvfx.ai/assets/adventure-music/index.json) |
| Adventure | [Sound effects](packs/adventure-sounds.md) | 15 | [JSON](https://openvfx.ai/assets/adventure-sounds/index.json) |
| Adventure | [Sprites](packs/adventure-sprites.md) | 3 | [JSON](https://openvfx.ai/assets/adventure-sprites/index.json) |
| Adventure | [Textures](packs/adventure-textures.md) | 5 | [JSON](https://openvfx.ai/assets/adventure-textures/index.json) |
| Adventure | [2K seamless pirate, western & urban terrain tiles](packs/tileset-genre-seamless-textures.md) | 32 | [JSON](https://openvfx.ai/assets/tileset-genre-seamless-textures/index.json) |
| Adventure | [Alpine, tropical, desert & space 360 skyboxes](packs/skybox-vista-360-panoramas.md) | 6 | [JSON](https://openvfx.ai/assets/skybox-vista-360-panoramas/index.json) |
| Adventure | [Ancient, mythic & sci-fi 360 skybox panoramas](packs/skybox-ancient-cosmic-panoramas.md) | 12 | [JSON](https://openvfx.ai/assets/skybox-ancient-cosmic-panoramas/index.json) |
| Adventure | [Ancient, mythic & sci-fi cast expression portraits](packs/world-epoch-cast-portraits.md) | 108 | [JSON](https://openvfx.ai/assets/world-epoch-cast-portraits/index.json) |
| Adventure | [Anime & visual novel music](packs/music-anime-vn.md) | 12 | [JSON](https://openvfx.ai/assets/music-anime-vn/index.json) |
| Adventure | [Anime visual novel backgrounds](packs/anime-vn-backgrounds.md) | 18 | [JSON](https://openvfx.ai/assets/anime-vn-backgrounds/index.json) |
| Adventure | [Anime visual novel portraits](packs/anime-vn-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/anime-vn-portraits/index.json) |
| Adventure | [Architecture doors, gates, arches & bridge props](packs/world-doors-gates-bridges-props.md) | 256 | [JSON](https://openvfx.ai/assets/world-doors-gates-bridges-props/index.json) |
| Adventure | [Biome foliage & clutter sprites](packs/biome-foliage-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/biome-foliage-sprites/index.json) |
| Adventure | [Biome trees, flora, boulders & crystals](packs/biome-flora-crystal-sprites.md) | 168 | [JSON](https://openvfx.ai/assets/biome-flora-crystal-sprites/index.json) |
| Adventure | [Biome trees, fungi, crystals & cave props](packs/biome-trees-foliage-cave-props.md) | 256 | [JSON](https://openvfx.ai/assets/biome-trees-foliage-cave-props/index.json) |
| Adventure | [Cel-anime style kit icons](packs/style-celanime-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-celanime-icons/index.json) |
| Adventure | [Cel-anime style kit sprites](packs/style-celanime-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-celanime-sprites/index.json) |
| Adventure | [Cel-anime style kit UI](packs/style-celanime-ui.md) | 32 | [JSON](https://openvfx.ai/assets/style-celanime-ui/index.json) |
| Adventure | [Creature-tamer 3-stage evolution sprites](packs/creature-tamer-evolution-sprites.md) | 162 | [JSON](https://openvfx.ai/assets/creature-tamer-evolution-sprites/index.json) |
| Adventure | [Dialogue, tutorial, cutscene & accessible UI](packs/dialogue-tutorial-cutscene-ui.md) | 80 | [JSON](https://openvfx.ai/assets/dialogue-tutorial-cutscene-ui/index.json) |
| Adventure | [Doors, traps, stations & pickup sprites](packs/dungeon-trap-pickup-sprites.md) | 128 | [JSON](https://openvfx.ai/assets/dungeon-trap-pickup-sprites/index.json) |
| Adventure | [Egyptian & Mayan temple world icons](packs/world-egyptmayan-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-egyptmayan-icons/index.json) |
| Adventure | [Egyptian & Mayan temple world sprites](packs/world-egyptmayan-sprites.md) | 98 | [JSON](https://openvfx.ai/assets/world-egyptmayan-sprites/index.json) |
| Adventure | [Extended parallax biome backgrounds](packs/parallax-biome-backgrounds.md) | 60 | [JSON](https://openvfx.ai/assets/parallax-biome-backgrounds/index.json) |
| Adventure | [Extended RPG genre 9-expression portraits](packs/extended-rpg-genre-portraits.md) | 126 | [JSON](https://openvfx.ai/assets/extended-rpg-genre-portraits/index.json) |
| Adventure | [Extended skybox panoramas](packs/skybox-extended-backgrounds.md) | 24 | [JSON](https://openvfx.ai/assets/skybox-extended-backgrounds/index.json) |
| Adventure | [Extended VN, arena & title backgrounds](packs/scene-arena-backgrounds.md) | 60 | [JSON](https://openvfx.ai/assets/scene-arena-backgrounds/index.json) |
| Adventure | [Frontier, metropolis & greenhouse parallax kits](packs/frontier-world-parallax-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/frontier-world-parallax-backgrounds/index.json) |
| Adventure | [Interactive props & trap sprites](packs/interactive-prop-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/interactive-prop-sprites/index.json) |
| Adventure | [Kingdom, cavern, megacity & forest parallax backdrops](packs/horizon-vista-parallax-backgrounds.md) | 6 | [JSON](https://openvfx.ai/assets/horizon-vista-parallax-backgrounds/index.json) |
| Adventure | [Metroidvania & platformer movement animations](packs/metroidvania-movement-animations.md) | 144 | [JSON](https://openvfx.ai/assets/metroidvania-movement-animations/index.json) |
| Adventure | [Metropolis, abyssal & biome 360 skyboxes](packs/skybox-metropolis-biome-panoramas.md) | 12 | [JSON](https://openvfx.ai/assets/skybox-metropolis-biome-panoramas/index.json) |
| Adventure | [Modular castles, village shops & buildings](packs/modular-world-building-sprites.md) | 126 | [JSON](https://openvfx.ai/assets/modular-world-building-sprites/index.json) |
| Adventure | [Multi-state destructibles & mechanical traps](packs/destructible-state-trap-sprites.md) | 144 | [JSON](https://openvfx.ai/assets/destructible-state-trap-sprites/index.json) |
| Adventure | [Niche world & venue backdrops](packs/niche-venue-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/niche-venue-backgrounds/index.json) |
| Adventure | [NPC & villager sprites](packs/npc-villager-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/npc-villager-sprites/index.json) |
| Adventure | [Overhead emotes & world-map sprites](packs/emote-worldmap-sprites.md) | 48 | [JSON](https://openvfx.ai/assets/emote-worldmap-sprites/index.json) |
| Adventure | [PBR nature textures](packs/pbr-nature-textures.md) | 96 | [JSON](https://openvfx.ai/assets/pbr-nature-textures/index.json) |
| Adventure | [Pirates, Wild West & superhero genre sprites](packs/pirates-western-superhero-sprites.md) | 300 | [JSON](https://openvfx.ai/assets/pirates-western-superhero-sprites/index.json) |
| Adventure | [Prehistoric dinosaur world icons](packs/world-prehistoric-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-prehistoric-icons/index.json) |
| Adventure | [Prehistoric dinosaur world sprites](packs/world-prehistoric-sprites.md) | 98 | [JSON](https://openvfx.ai/assets/world-prehistoric-sprites/index.json) |
| Adventure | [Prehistoric, Atlantis & cosmic parallax kits](packs/world-epoch-parallax-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/world-epoch-parallax-backgrounds/index.json) |
| Adventure | [Procedural ambience loops](packs/procedural-ambience-sounds.md) | 16 | [JSON](https://openvfx.ai/assets/procedural-ambience-sounds/index.json) |
| Adventure | [Sketchbook ink & wash style kit icons](packs/style-sketchbook-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-sketchbook-icons/index.json) |
| Adventure | [Sketchbook ink & wash style kit sprites](packs/style-sketchbook-sprites.md) | 25 | [JSON](https://openvfx.ai/assets/style-sketchbook-sprites/index.json) |
| Adventure | [Sketchbook ink & wash style kit UI](packs/style-sketchbook-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-sketchbook-ui/index.json) |
| Adventure | [Skybox environment panoramas](packs/skybox-panoramas.md) | 14 | [JSON](https://openvfx.ai/assets/skybox-panoramas/index.json) |
| Adventure | [Speech bubbles, emotes & map UI](packs/narrative-emote-ui.md) | 60 | [JSON](https://openvfx.ai/assets/narrative-emote-ui/index.json) |
| Adventure | [Steampunk, pirate & sakura parallax kits](packs/parallax-themed-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/parallax-themed-backgrounds/index.json) |
| Adventure | [Sumi-e ink wash style kit icons](packs/style-sumie-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-sumie-icons/index.json) |
| Adventure | [Sumi-e ink wash style kit sprites](packs/style-sumie-sprites.md) | 25 | [JSON](https://openvfx.ai/assets/style-sumie-sprites/index.json) |
| Adventure | [Sumi-e ink wash style kit UI](packs/style-sumie-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-sumie-ui/index.json) |
| Adventure | [Survival benches, shelters & campfires](packs/survival-bench-shelter-sprites.md) | 54 | [JSON](https://openvfx.ai/assets/survival-bench-shelter-sprites/index.json) |
| Adventure | [Survival ores, ingots, tools & camp gear](packs/survival-ore-tool-icons.md) | 160 | [JSON](https://openvfx.ai/assets/survival-ore-tool-icons/index.json) |
| Adventure | [Title screen backgrounds](packs/title-screen-backgrounds.md) | 6 | [JSON](https://openvfx.ai/assets/title-screen-backgrounds/index.json) |
| Adventure | [Toon adventure backgrounds](packs/toon-adventure-backgrounds.md) | 4 | [JSON](https://openvfx.ai/assets/toon-adventure-backgrounds/index.json) |
| Adventure | [Toon adventure icons](packs/toon-adventure-icons.md) | 6 | [JSON](https://openvfx.ai/assets/toon-adventure-icons/index.json) |
| Adventure | [Toon adventure portraits](packs/toon-adventure-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/toon-adventure-portraits/index.json) |
| Adventure | [Town lighting, chests, market & tavern props](packs/town-lighting-containers-market-props.md) | 256 | [JSON](https://openvfx.ai/assets/town-lighting-containers-market-props/index.json) |
| Adventure | [Trees, crops, furniture & 2D buildings](packs/world-foliage-building-sprites.md) | 90 | [JSON](https://openvfx.ai/assets/world-foliage-building-sprites/index.json) |
| Adventure | [Ukiyo-e woodblock style kit icons](packs/style-woodblock-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-woodblock-icons/index.json) |
| Adventure | [Ukiyo-e woodblock style kit sprites](packs/style-woodblock-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-woodblock-sprites/index.json) |
| Adventure | [Ukiyo-e woodblock style kit UI](packs/style-woodblock-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-woodblock-ui/index.json) |
| Adventure | [Victorian steampunk world icons](packs/world-steampunk-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-steampunk-icons/index.json) |
| Adventure | [Victorian steampunk world sprites](packs/world-steampunk-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-steampunk-sprites/index.json) |
| Adventure | [Victorian steampunk world UI](packs/world-steampunk-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-steampunk-ui/index.json) |
| Adventure | [Wasteland, pirate, steampunk & mythic sprites](packs/historical-world-sprites.md) | 186 | [JSON](https://openvfx.ai/assets/historical-world-sprites/index.json) |
| Adventure | [Wild West frontier world icons](packs/world-wildwest-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-wildwest-icons/index.json) |
| Adventure | [Wild West frontier world sprites](packs/world-wildwest-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-wildwest-sprites/index.json) |
| Adventure | [Wild West frontier world UI](packs/world-wildwest-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-wildwest-ui/index.json) |
| Adventure | [World 360 skybox panoramas](packs/skybox-world-panoramas.md) | 12 | [JSON](https://openvfx.ai/assets/skybox-world-panoramas/index.json) |
| Adventure | [World biome parallax backgrounds](packs/parallax-worlds-backgrounds.md) | 24 | [JSON](https://openvfx.ai/assets/parallax-worlds-backgrounds/index.json) |
| Adventure | [World cast 9-expression dialogue portraits](packs/world-cast-dialogue-portraits.md) | 108 | [JSON](https://openvfx.ai/assets/world-cast-dialogue-portraits/index.json) |
| Adventure | [World cast expression portraits](packs/world-cast-portraits.md) | 72 | [JSON](https://openvfx.ai/assets/world-cast-portraits/index.json) |
| Arcade | [Sound effects](packs/arcade-sounds.md) | 15 | [JSON](https://openvfx.ai/assets/arcade-sounds/index.json) |
| Arcade | [Action & combat music](packs/music-action-combat.md) | 12 | [JSON](https://openvfx.ai/assets/music-action-combat/index.json) |
| Arcade | [Art Deco style kit icons](packs/style-artdeco-icons.md) | 32 | [JSON](https://openvfx.ai/assets/style-artdeco-icons/index.json) |
| Arcade | [Art Deco style kit sprites](packs/style-artdeco-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-artdeco-sprites/index.json) |
| Arcade | [Art Deco style kit UI](packs/style-artdeco-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-artdeco-ui/index.json) |
| Arcade | [Bauhaus flat style kit icons](packs/style-bauhaus-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-bauhaus-icons/index.json) |
| Arcade | [Bauhaus flat style kit sprites](packs/style-bauhaus-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-bauhaus-sprites/index.json) |
| Arcade | [Bauhaus flat style kit UI](packs/style-bauhaus-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-bauhaus-ui/index.json) |
| Arcade | [Combat slash smear & explosion VFX sprites](packs/combat-vfx-sprites.md) | 64 | [JSON](https://openvfx.ai/assets/combat-vfx-sprites/index.json) |
| Arcade | [Cursors, reticles, frames & accessibility UI](packs/tactical-hud-accessible-ui.md) | 128 | [JSON](https://openvfx.ai/assets/tactical-hud-accessible-ui/index.json) |
| Arcade | [Eight structural style HUD icon kits](packs/extension-style-kit-icons.md) | 128 | [JSON](https://openvfx.ai/assets/extension-style-kit-icons/index.json) |
| Arcade | [Eight structural style showcase kits](packs/extension-style-kit-sprites.md) | 72 | [JSON](https://openvfx.ai/assets/extension-style-kit-sprites/index.json) |
| Arcade | [Eight-style 9-slice UI kits](packs/themed-9slice-ui.md) | 128 | [JSON](https://openvfx.ai/assets/themed-9slice-ui/index.json) |
| Arcade | [Elemental combat VFX & ground aura sprites](packs/elemental-vfx-aura-sprites.md) | 96 | [JSON](https://openvfx.ai/assets/elemental-vfx-aura-sprites/index.json) |
| Arcade | [Fighting & martial arts animation frames](packs/fighting-martial-animations.md) | 144 | [JSON](https://openvfx.ai/assets/fighting-martial-animations/index.json) |
| Arcade | [Genre showcase sprites](packs/showcase-game-sprites.md) | 40 | [JSON](https://openvfx.ai/assets/showcase-game-sprites/index.json) |
| Arcade | [HUD cursors, frames & banners](packs/hud-cursor-banner-ui.md) | 60 | [JSON](https://openvfx.ai/assets/hud-cursor-banner-ui/index.json) |
| Arcade | [Minigame & physics mechanic sprites](packs/minigame-mechanic-sprites.md) | 56 | [JSON](https://openvfx.ai/assets/minigame-mechanic-sprites/index.json) |
| Arcade | [Niche world, venue & arcade sports sprites](packs/niche-venue-sports-sprites.md) | 96 | [JSON](https://openvfx.ai/assets/niche-venue-sports-sprites/index.json) |
| Arcade | [Procedural 9-slice UI & keycaps](packs/procedural-ui-kits.md) | 96 | [JSON](https://openvfx.ai/assets/procedural-ui-kits/index.json) |
| Arcade | [Procedural game sound effects](packs/procedural-game-sounds.md) | 44 | [JSON](https://openvfx.ai/assets/procedural-game-sounds/index.json) |
| Arcade | [Procedural musical stingers](packs/procedural-music-stingers.md) | 12 | [JSON](https://openvfx.ai/assets/procedural-music-stingers/index.json) |
| Arcade | [Projectiles & pickup sprites](packs/projectile-pickup-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/projectile-pickup-sprites/index.json) |
| Arcade | [Projectiles, slash arcs, auras & explosion VFX](packs/combat-projectile-slash-explosion-vfx.md) | 242 | [JSON](https://openvfx.ai/assets/combat-projectile-slash-explosion-vfx/index.json) |
| Arcade | [Racing HUD gauges & tuning part icons](packs/racing-hud-tuning-icons.md) | 32 | [JSON](https://openvfx.ai/assets/racing-hud-tuning-icons/index.json) |
| Arcade | [Racing karts, drift cars & track props](packs/racing-kart-track-sprites.md) | 154 | [JSON](https://openvfx.ai/assets/racing-kart-track-sprites/index.json) |
| Arcade | [Retro 32-bit low-poly style kit icons](packs/style-ps1retro-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-ps1retro-icons/index.json) |
| Arcade | [Retro 32-bit low-poly style kit sprites](packs/style-ps1retro-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-ps1retro-sprites/index.json) |
| Arcade | [Retro 32-bit low-poly style kit UI](packs/style-ps1retro-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-ps1retro-ui/index.json) |
| Arcade | [Retro chiptune music](packs/music-retro-chiptune.md) | 12 | [JSON](https://openvfx.ai/assets/music-retro-chiptune/index.json) |
| Arcade | [Rhythm, gacha, skill-tree & shop UI](packs/rhythm-gacha-skilltree-ui.md) | 80 | [JSON](https://openvfx.ai/assets/rhythm-gacha-skilltree-ui/index.json) |
| Arcade | [Rhythm, idle & meta-shop UI](packs/rhythm-meta-ui.md) | 60 | [JSON](https://openvfx.ai/assets/rhythm-meta-ui/index.json) |
| Arcade | [Rhythm, idle, gacha, hacking & cockpit UI](packs/rhythm-idle-hacking-ui.md) | 57 | [JSON](https://openvfx.ai/assets/rhythm-idle-hacking-ui/index.json) |
| Arcade | [RPG HUD, mobile controls & accessible UI](packs/hud-mobile-accessible-ui.md) | 224 | [JSON](https://openvfx.ai/assets/hud-mobile-accessible-ui/index.json) |
| Arcade | [RPG inventory slots, HUD bars & menu frames](packs/rpg-hud-menu-slot-ui.md) | 320 | [JSON](https://openvfx.ai/assets/rpg-hud-menu-slot-ui/index.json) |
| Arcade | [Speech bubbles, gamepad & touch control UI](packs/speech-bubble-gamepad-touch-ui.md) | 256 | [JSON](https://openvfx.ai/assets/speech-bubble-gamepad-touch-ui/index.json) |
| Arcade | [Sports balls, gear, jerseys & trophies](packs/sports-gear-trophy-icons.md) | 128 | [JSON](https://openvfx.ai/assets/sports-gear-trophy-icons/index.json) |
| Arcade | [Sports, casino, board & arcade minigame sprites](packs/sports-casino-arcade-minigame-sprites.md) | 242 | [JSON](https://openvfx.ai/assets/sports-casino-arcade-minigame-sprites/index.json) |
| Arcade | [Stadium goals, props & athlete sprites](packs/sports-stadium-athlete-sprites.md) | 54 | [JSON](https://openvfx.ai/assets/sports-stadium-athlete-sprites/index.json) |
| Arcade | [Title screen crests & emblems](packs/title-crest-ui.md) | 16 | [JSON](https://openvfx.ai/assets/title-crest-ui/index.json) |
| Arcade | [Voxel cube style kit icons](packs/style-voxel-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-voxel-icons/index.json) |
| Arcade | [Voxel cube style kit sprites](packs/style-voxel-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-voxel-sprites/index.json) |
| Arcade | [Voxel cube style kit UI](packs/style-voxel-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-voxel-ui/index.json) |
| Arcade | [Weather, calendar, compass & minimap HUD UI](packs/weather-calendar-minimap-ui.md) | 256 | [JSON](https://openvfx.ai/assets/weather-calendar-minimap-ui/index.json) |
| Casual | [3D models](packs/casual-models.md) | 111 | [JSON](https://openvfx.ai/assets/casual-models/index.json) |
| Casual | [Backgrounds](packs/casual-backgrounds.md) | 2 | [JSON](https://openvfx.ai/assets/casual-backgrounds/index.json) |
| Casual | [Icons](packs/casual-icons.md) | 281 | [JSON](https://openvfx.ai/assets/casual-icons/index.json) |
| Casual | [Music](packs/casual-music.md) | 15 | [JSON](https://openvfx.ai/assets/casual-music/index.json) |
| Casual | [Portraits](packs/casual-portraits.md) | 12 | [JSON](https://openvfx.ai/assets/casual-portraits/index.json) |
| Casual | [Sprites](packs/casual-sprites.md) | 270 | [JSON](https://openvfx.ai/assets/casual-sprites/index.json) |
| Casual | [Board & match-3 puzzle sprites](packs/board-puzzle-sprites.md) | 40 | [JSON](https://openvfx.ai/assets/board-puzzle-sprites/index.json) |
| Casual | [Candy & Toyland world icons](packs/world-candytoy-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-candytoy-icons/index.json) |
| Casual | [Candy & Toyland world sprites](packs/world-candytoy-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-candytoy-sprites/index.json) |
| Casual | [Candy & Toyland world UI](packs/world-candytoy-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-candytoy-ui/index.json) |
| Casual | [Chalkboard style kit icons](packs/style-chalkboard-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-chalkboard-icons/index.json) |
| Casual | [Chalkboard style kit sprites](packs/style-chalkboard-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-chalkboard-sprites/index.json) |
| Casual | [Chalkboard style kit UI](packs/style-chalkboard-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-chalkboard-ui/index.json) |
| Casual | [Claymation miniature style kit icons](packs/style-claymation-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-claymation-icons/index.json) |
| Casual | [Claymation miniature style kit sprites](packs/style-claymation-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-claymation-sprites/index.json) |
| Casual | [Claymation miniature style kit UI](packs/style-claymation-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-claymation-ui/index.json) |
| Casual | [Cooking, fishing, pet & escape sprites](packs/cooking-fishing-vpet-escape-sprites.md) | 96 | [JSON](https://openvfx.ai/assets/cooking-fishing-vpet-escape-sprites/index.json) |
| Casual | [Cozy & casual music](packs/music-cozy-casual.md) | 12 | [JSON](https://openvfx.ai/assets/music-cozy-casual/index.json) |
| Casual | [Cozy cafe counters, shops & cafe pets](packs/cozy-cafe-interior-pet-sprites.md) | 54 | [JSON](https://openvfx.ai/assets/cozy-cafe-interior-pet-sprites/index.json) |
| Casual | [Cozy cafe dishes, drinks & shop icons](packs/cozy-cafe-bakery-icons.md) | 160 | [JSON](https://openvfx.ai/assets/cozy-cafe-bakery-icons/index.json) |
| Casual | [Cozy storybook backgrounds](packs/cozy-farm-backgrounds.md) | 4 | [JSON](https://openvfx.ai/assets/cozy-farm-backgrounds/index.json) |
| Casual | [Cozy storybook farm icons](packs/cozy-farm-icons.md) | 50 | [JSON](https://openvfx.ai/assets/cozy-farm-icons/index.json) |
| Casual | [Cozy storybook portraits](packs/cozy-farm-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/cozy-farm-portraits/index.json) |
| Casual | [Dice, chess, tokens & puzzle sprites](packs/tabletop-dice-puzzle-sprites.md) | 96 | [JSON](https://openvfx.ai/assets/tabletop-dice-puzzle-sprites/index.json) |
| Casual | [Fishing, aquarium & 64 aquatic species sprites](packs/fishing-aquarium-species-sprites.md) | 320 | [JSON](https://openvfx.ai/assets/fishing-aquarium-species-sprites/index.json) |
| Casual | [Gardening, greenhouse & bonsai plant sprites](packs/gardening-greenhouse-bonsai-sprites.md) | 324 | [JSON](https://openvfx.ai/assets/gardening-greenhouse-bonsai-sprites/index.json) |
| Casual | [Hospital, transit, kitchen, court & seasonal kits](packs/venue-seasonal-kit-sprites.md) | 182 | [JSON](https://openvfx.ai/assets/venue-seasonal-kit-sprites/index.json) |
| Casual | [Modern Japan slice-of-life world icons](packs/world-modernjapan-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-modernjapan-icons/index.json) |
| Casual | [Modern Japan slice-of-life world sprites](packs/world-modernjapan-sprites.md) | 306 | [JSON](https://openvfx.ai/assets/world-modernjapan-sprites/index.json) |
| Casual | [Modern Japan slice-of-life world UI](packs/world-modernjapan-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-modernjapan-ui/index.json) |
| Casual | [Niche & seasonal world backgrounds](packs/seasonal-world-backgrounds.md) | 24 | [JSON](https://openvfx.ai/assets/seasonal-world-backgrounds/index.json) |
| Casual | [Niche & seasonal world sprites](packs/seasonal-world-sprites.md) | 36 | [JSON](https://openvfx.ai/assets/seasonal-world-sprites/index.json) |
| Casual | [Papercraft diorama style kit icons](packs/style-papercraft-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-papercraft-icons/index.json) |
| Casual | [Papercraft diorama style kit sprites](packs/style-papercraft-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-papercraft-sprites/index.json) |
| Casual | [Papercraft diorama style kit UI](packs/style-papercraft-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-papercraft-ui/index.json) |
| Casual | [Pets, familiars & mount sprites](packs/companion-mount-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/companion-mount-sprites/index.json) |
| Casual | [Potions, food, crops & survival icons](packs/consumable-culinary-icons.md) | 128 | [JSON](https://openvfx.ai/assets/consumable-culinary-icons/index.json) |
| Casual | [Seasonal & menu music](packs/music-seasonal-menus.md) | 12 | [JSON](https://openvfx.ai/assets/music-seasonal-menus/index.json) |
| Casual | [Seasonal live-ops backdrops](packs/seasonal-festival-backgrounds.md) | 5 | [JSON](https://openvfx.ai/assets/seasonal-festival-backgrounds/index.json) |
| Casual | [Seasonal live-ops holiday sprites](packs/seasonal-festival-sprites.md) | 80 | [JSON](https://openvfx.ai/assets/seasonal-festival-sprites/index.json) |
| Casual | [Stylized surface plates](packs/stylized-surface-textures.md) | 24 | [JSON](https://openvfx.ai/assets/stylized-surface-textures/index.json) |
| Fantasy | [3D models](packs/fantasy-models.md) | 4 | [JSON](https://openvfx.ai/assets/fantasy-models/index.json) |
| Fantasy | [Backgrounds](packs/fantasy-backgrounds.md) | 13 | [JSON](https://openvfx.ai/assets/fantasy-backgrounds/index.json) |
| Fantasy | [Icons](packs/fantasy-icons.md) | 57 | [JSON](https://openvfx.ai/assets/fantasy-icons/index.json) |
| Fantasy | [Music](packs/fantasy-music.md) | 4 | [JSON](https://openvfx.ai/assets/fantasy-music/index.json) |
| Fantasy | [Portraits](packs/fantasy-portraits.md) | 2 | [JSON](https://openvfx.ai/assets/fantasy-portraits/index.json) |
| Fantasy | [Sprites](packs/fantasy-sprites.md) | 46 | [JSON](https://openvfx.ai/assets/fantasy-sprites/index.json) |
| Fantasy | [12-tier RPG armor set icons](packs/tiered-armor-set-icons.md) | 288 | [JSON](https://openvfx.ai/assets/tiered-armor-set-icons/index.json) |
| Fantasy | [14-element spell, beam & burst VFX sprites](packs/fourteen-element-spell-vfx-sprites.md) | 512 | [JSON](https://openvfx.ai/assets/fourteen-element-spell-vfx-sprites/index.json) |
| Fantasy | [2K seamless 2D world & dungeon terrain tiles](packs/tileset-2d-world-seamless-textures.md) | 16 | [JSON](https://openvfx.ai/assets/tileset-2d-world-seamless-textures/index.json) |
| Fantasy | [2K seamless mythic, world & biome terrain tiles](packs/tileset-epoch-seamless-textures.md) | 32 | [JSON](https://openvfx.ai/assets/tileset-epoch-seamless-textures/index.json) |
| Fantasy | [2K seamless world & biome terrain tiles](packs/tileset-seamless-2k-textures.md) | 24 | [JSON](https://openvfx.ai/assets/tileset-seamless-2k-textures/index.json) |
| Fantasy | [Arabian Nights world icons](packs/world-arabian-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-arabian-icons/index.json) |
| Fantasy | [Arabian Nights world sprites](packs/world-arabian-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-arabian-sprites/index.json) |
| Fantasy | [Arabian Nights world UI](packs/world-arabian-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-arabian-ui/index.json) |
| Fantasy | [Arcane, holy, nature & tech skill icons](packs/rpg-arcane-tech-nature-skill-icons.md) | 240 | [JSON](https://openvfx.ai/assets/rpg-arcane-tech-nature-skill-icons/index.json) |
| Fantasy | [Arsenal, firearms, armor & cyberware icons](packs/arsenal-armor-icons.md) | 128 | [JSON](https://openvfx.ai/assets/arsenal-armor-icons/index.json) |
| Fantasy | [Battle arena & room backgrounds](packs/battle-arena-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/battle-arena-backgrounds/index.json) |
| Fantasy | [Battle arena, interior & title backdrops](packs/arena-interior-title-backgrounds.md) | 24 | [JSON](https://openvfx.ai/assets/arena-interior-title-backgrounds/index.json) |
| Fantasy | [Dungeon traps, lighting & interior furniture](packs/dungeon-furniture-trap-sprites.md) | 182 | [JSON](https://openvfx.ai/assets/dungeon-furniture-trap-sprites/index.json) |
| Fantasy | [Elemental & martial combat skill icons](packs/rpg-elemental-martial-skill-icons.md) | 240 | [JSON](https://openvfx.ai/assets/rpg-elemental-martial-skill-icons/index.json) |
| Fantasy | [Elemental ability & status icons](packs/elemental-ability-icons.md) | 128 | [JSON](https://openvfx.ai/assets/elemental-ability-icons/index.json) |
| Fantasy | [Elemental weapons, armor & firearm icons](packs/elemental-arsenal-armor-icons.md) | 128 | [JSON](https://openvfx.ai/assets/elemental-arsenal-armor-icons/index.json) |
| Fantasy | [Elemental, slime, golem & arcane bestiary sprites](packs/bestiary-elemental-slime-construct-sprites.md) | 196 | [JSON](https://openvfx.ai/assets/bestiary-elemental-slime-construct-sprites/index.json) |
| Fantasy | [Enemy & boss sprites](packs/enemy-creature-sprites.md) | 120 | [JSON](https://openvfx.ai/assets/enemy-creature-sprites/index.json) |
| Fantasy | [Exotic mounts, familiars & companion bots](packs/exotic-mount-companion-sprites.md) | 54 | [JSON](https://openvfx.ai/assets/exotic-mount-companion-sprites/index.json) |
| Fantasy | [Extended cast expression portraits](packs/cast-expression-portraits.md) | 64 | [JSON](https://openvfx.ai/assets/cast-expression-portraits/index.json) |
| Fantasy | [Extended RPG gear & armor icons](packs/rpg-equipment-icons.md) | 60 | [JSON](https://openvfx.ai/assets/rpg-equipment-icons/index.json) |
| Fantasy | [Fairy & mushroom woodland world icons](packs/world-fairywood-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-fairywood-icons/index.json) |
| Fantasy | [Fairy & mushroom woodland world sprites](packs/world-fairywood-sprites.md) | 306 | [JSON](https://openvfx.ai/assets/world-fairywood-sprites/index.json) |
| Fantasy | [Fairy & mushroom woodland world UI](packs/world-fairywood-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-fairywood-ui/index.json) |
| Fantasy | [Fantasy RPG music](packs/music-fantasy-rpg.md) | 14 | [JSON](https://openvfx.ai/assets/music-fantasy-rpg/index.json) |
| Fantasy | [Fantasy stylized portraits](packs/fantasy-stylized-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/fantasy-stylized-portraits/index.json) |
| Fantasy | [Fantasy tavern, alchemy & historical interior props](packs/fantasy-historical-interior-sprites.md) | 144 | [JSON](https://openvfx.ai/assets/fantasy-historical-interior-sprites/index.json) |
| Fantasy | [Grimoires, spell scrolls & arcane rune icons](packs/grimoire-spell-rune-icons.md) | 288 | [JSON](https://openvfx.ai/assets/grimoire-spell-rune-icons/index.json) |
| Fantasy | [Hero 2D animation frame sets](packs/hero-animation-cycles.md) | 288 | [JSON](https://openvfx.ai/assets/hero-animation-cycles/index.json) |
| Fantasy | [Hero action & world character sprites](packs/hero-action-sprites.md) | 90 | [JSON](https://openvfx.ai/assets/hero-action-sprites/index.json) |
| Fantasy | [Hero character sprites](packs/hero-character-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/hero-character-sprites/index.json) |
| Fantasy | [Isometric dungeon, city & modular wall props](packs/isometric-dungeon-city-props.md) | 288 | [JSON](https://openvfx.ai/assets/isometric-dungeon-city-props/index.json) |
| Fantasy | [Norse Viking & frostfjord world icons](packs/world-norse-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-norse-icons/index.json) |
| Fantasy | [Norse Viking & frostfjord world sprites](packs/world-norse-sprites.md) | 98 | [JSON](https://openvfx.ai/assets/world-norse-sprites/index.json) |
| Fantasy | [Paper-doll modular equipment sprites](packs/paperdoll-equipment-sprites.md) | 112 | [JSON](https://openvfx.ai/assets/paperdoll-equipment-sprites/index.json) |
| Fantasy | [Pelts, leather, herbs & crafting material icons](packs/pelts-herbs-alchemy-icons.md) | 288 | [JSON](https://openvfx.ai/assets/pelts-herbs-alchemy-icons/index.json) |
| Fantasy | [Pixel RPG icons](packs/pixel-rpg-icons.md) | 29 | [JSON](https://openvfx.ai/assets/pixel-rpg-icons/index.json) |
| Fantasy | [Roguelike relics, curses & tarot boons](packs/roguelike-relic-curse-icons.md) | 160 | [JSON](https://openvfx.ai/assets/roguelike-relic-curse-icons/index.json) |
| Fantasy | [Roguelike shrines, doors & mini-bosses](packs/roguelike-shrine-boss-sprites.md) | 54 | [JSON](https://openvfx.ai/assets/roguelike-shrine-boss-sprites/index.json) |
| Fantasy | [RPG alchemy, potions & provisions icons](packs/rpg-alchemy-consumables-vault-icons.md) | 224 | [JSON](https://openvfx.ai/assets/rpg-alchemy-consumables-vault-icons/index.json) |
| Fantasy | [RPG armor, cloaks & jewelry icons](packs/rpg-armor-jewelry-vault-icons.md) | 224 | [JSON](https://openvfx.ai/assets/rpg-armor-jewelry-vault-icons/index.json) |
| Fantasy | [RPG coins, gems, crafting & loot icons](packs/rpg-economy-loot-crafting-icons.md) | 224 | [JSON](https://openvfx.ai/assets/rpg-economy-loot-crafting-icons/index.json) |
| Fantasy | [RPG keys, tomes, gems & ancient relic icons](packs/rpg-key-tome-relic-icons.md) | 288 | [JSON](https://openvfx.ai/assets/rpg-key-tome-relic-icons/index.json) |
| Fantasy | [RPG potions, elixirs, herbs & rations icons](packs/rpg-potion-elixir-food-icons.md) | 256 | [JSON](https://openvfx.ai/assets/rpg-potion-elixir-food-icons/index.json) |
| Fantasy | [RPG rings, amulets, scrolls, gems & alchemy icons](packs/rpg-loot-alchemy-gem-icons.md) | 224 | [JSON](https://openvfx.ai/assets/rpg-loot-alchemy-gem-icons/index.json) |
| Fantasy | [RPG weapons & arms vault icons](packs/rpg-arms-weapons-vault-icons.md) | 224 | [JSON](https://openvfx.ai/assets/rpg-arms-weapons-vault-icons/index.json) |
| Fantasy | [Seamless terrain & tileset swatches](packs/tileset-terrain-textures.md) | 60 | [JSON](https://openvfx.ai/assets/tileset-terrain-textures/index.json) |
| Fantasy | [Skill-tree nodes, perks & combat status icons](packs/skilltree-perk-status-icons.md) | 288 | [JSON](https://openvfx.ai/assets/skilltree-perk-status-icons/index.json) |
| Fantasy | [Stained glass mosaic style kit icons](packs/style-stainedglass-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-stainedglass-icons/index.json) |
| Fantasy | [Stained glass mosaic style kit sprites](packs/style-stainedglass-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-stainedglass-sprites/index.json) |
| Fantasy | [Stained glass mosaic style kit UI](packs/style-stainedglass-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-stainedglass-ui/index.json) |
| Fantasy | [Stylized UV & surface plate textures](packs/sculta-stylized-surface-textures.md) | 24 | [JSON](https://openvfx.ai/assets/sculta-stylized-surface-textures/index.json) |
| Fantasy | [Stylized UV surface textures](packs/stylized-uv-textures.md) | 40 | [JSON](https://openvfx.ai/assets/stylized-uv-textures/index.json) |
| Fantasy | [Sunken Atlantis world icons](packs/world-atlantis-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-atlantis-icons/index.json) |
| Fantasy | [Sunken Atlantis world sprites](packs/world-atlantis-sprites.md) | 98 | [JSON](https://openvfx.ai/assets/world-atlantis-sprites/index.json) |
| Fantasy | [Top-down 4-direction RPG character animations](packs/topdown-rpg-4dir-animations.md) | 144 | [JSON](https://openvfx.ai/assets/topdown-rpg-4dir-animations/index.json) |
| Fantasy | [VFX skill & spell icons](packs/vfx-skill-icons.md) | 60 | [JSON](https://openvfx.ai/assets/vfx-skill-icons/index.json) |
| Fantasy | [Wild beasts, giant insects & dragon sprites](packs/bestiary-beast-insect-dragon-sprites.md) | 212 | [JSON](https://openvfx.ai/assets/bestiary-beast-insect-dragon-sprites/index.json) |
| Fantasy | [World biome seamless terrain tiles](packs/tileset-worlds-textures.md) | 32 | [JSON](https://openvfx.ai/assets/tileset-worlds-textures/index.json) |
| Horror | [Music](packs/horror-music.md) | 1 | [JSON](https://openvfx.ai/assets/horror-music/index.json) |
| Horror | [Sprites](packs/horror-sprites.md) | 6 | [JSON](https://openvfx.ai/assets/horror-sprites/index.json) |
| Horror | [1920s detective noir world icons](packs/world-noir1920s-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-noir1920s-icons/index.json) |
| Horror | [1920s detective noir world sprites](packs/world-noir1920s-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-noir1920s-sprites/index.json) |
| Horror | [1920s detective noir world UI](packs/world-noir1920s-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-noir1920s-ui/index.json) |
| Horror | [Abyssal, cellular, liminal, noir & carnival sprites](packs/niche-world-depth-sprites.md) | 186 | [JSON](https://openvfx.ai/assets/niche-world-depth-sprites/index.json) |
| Horror | [Boss enrage & mecha animation frames](packs/boss-enrage-mecha-animations.md) | 144 | [JSON](https://openvfx.ai/assets/boss-enrage-mecha-animations/index.json) |
| Horror | [Enemy & boss 2D animation cycles](packs/enemy-animation-cycles.md) | 144 | [JSON](https://openvfx.ai/assets/enemy-animation-cycles/index.json) |
| Horror | [Gothic etching style kit icons](packs/style-etching-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-etching-icons/index.json) |
| Horror | [Gothic etching style kit sprites](packs/style-etching-sprites.md) | 32 | [JSON](https://openvfx.ai/assets/style-etching-sprites/index.json) |
| Horror | [Gothic etching style kit UI](packs/style-etching-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-etching-ui/index.json) |
| Horror | [Gothic horror & cozy home interior props](packs/gothic-horror-cozy-interior-props.md) | 256 | [JSON](https://openvfx.ai/assets/gothic-horror-cozy-interior-props/index.json) |
| Horror | [Grim horror backgrounds](packs/grim-horror-backgrounds.md) | 4 | [JSON](https://openvfx.ai/assets/grim-horror-backgrounds/index.json) |
| Horror | [Grim horror portraits](packs/grim-horror-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/grim-horror-portraits/index.json) |
| Horror | [Horror & stealth music](packs/music-horror-stealth.md) | 12 | [JSON](https://openvfx.ai/assets/music-horror-stealth/index.json) |
| Horror | [Post-apocalyptic wasteland world icons](packs/world-wasteland-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-wasteland-icons/index.json) |
| Horror | [Post-apocalyptic wasteland world sprites](packs/world-wasteland-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-wasteland-sprites/index.json) |
| Horror | [Post-apocalyptic wasteland world UI](packs/world-wasteland-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-wasteland-ui/index.json) |
| Horror | [Survival horror creatures & sanity props](packs/horror-creature-sanity-sprites.md) | 346 | [JSON](https://openvfx.ai/assets/horror-creature-sanity-sprites/index.json) |
| Horror | [Undead, demon, cultist & dark bestiary sprites](packs/bestiary-undead-demon-cultist-sprites.md) | 196 | [JSON](https://openvfx.ai/assets/bestiary-undead-demon-cultist-sprites/index.json) |
| Horror | [World boss, cosmic & critter sprites](packs/boss-creature-sprites.md) | 90 | [JSON](https://openvfx.ai/assets/boss-creature-sprites/index.json) |
| Sci-fi | [3D models](packs/sci-fi-models.md) | 20 | [JSON](https://openvfx.ai/assets/sci-fi-models/index.json) |
| Sci-fi | [Backgrounds](packs/sci-fi-backgrounds.md) | 42 | [JSON](https://openvfx.ai/assets/sci-fi-backgrounds/index.json) |
| Sci-fi | [Icons](packs/sci-fi-icons.md) | 28 | [JSON](https://openvfx.ai/assets/sci-fi-icons/index.json) |
| Sci-fi | [Music](packs/sci-fi-music.md) | 17 | [JSON](https://openvfx.ai/assets/sci-fi-music/index.json) |
| Sci-fi | [Portraits](packs/sci-fi-portraits.md) | 11 | [JSON](https://openvfx.ai/assets/sci-fi-portraits/index.json) |
| Sci-fi | [Sound effects](packs/sci-fi-sounds.md) | 11 | [JSON](https://openvfx.ai/assets/sci-fi-sounds/index.json) |
| Sci-fi | [Sprites](packs/sci-fi-sprites.md) | 123 | [JSON](https://openvfx.ai/assets/sci-fi-sprites/index.json) |
| Sci-fi | [Textures](packs/sci-fi-textures.md) | 15 | [JSON](https://openvfx.ai/assets/sci-fi-textures/index.json) |
| Sci-fi | [UI elements](packs/sci-fi-ui.md) | 2 | [JSON](https://openvfx.ai/assets/sci-fi-ui/index.json) |
| Sci-fi | [Alien bio-hive world icons](packs/world-alienbio-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-alienbio-icons/index.json) |
| Sci-fi | [Alien bio-hive world sprites](packs/world-alienbio-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-alienbio-sprites/index.json) |
| Sci-fi | [Alien bio-hive world UI](packs/world-alienbio-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-alienbio-ui/index.json) |
| Sci-fi | [Cybernetics, tactical gear & music icons](packs/cybernetics-tactical-music-icons.md) | 288 | [JSON](https://openvfx.ai/assets/cybernetics-tactical-music-icons/index.json) |
| Sci-fi | [Cyberpunk neon portraits](packs/cyberpunk-neon-portraits.md) | 8 | [JSON](https://openvfx.ai/assets/cyberpunk-neon-portraits/index.json) |
| Sci-fi | [Cyberpunk, modern & horror interior props](packs/modern-scifi-horror-interior-sprites.md) | 144 | [JSON](https://openvfx.ai/assets/modern-scifi-horror-interior-sprites/index.json) |
| Sci-fi | [Deep-space asteroid mining world icons](packs/world-spacemining-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-spacemining-icons/index.json) |
| Sci-fi | [Deep-space asteroid mining world sprites](packs/world-spacemining-sprites.md) | 306 | [JSON](https://openvfx.ai/assets/world-spacemining-sprites/index.json) |
| Sci-fi | [Deep-space asteroid mining world UI](packs/world-spacemining-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-spacemining-ui/index.json) |
| Sci-fi | [Dyson Sphere megastructure world icons](packs/world-dysonsphere-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-dysonsphere-icons/index.json) |
| Sci-fi | [Dyson Sphere megastructure world sprites](packs/world-dysonsphere-sprites.md) | 146 | [JSON](https://openvfx.ai/assets/world-dysonsphere-sprites/index.json) |
| Sci-fi | [Dyson Sphere megastructure world UI](packs/world-dysonsphere-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-dysonsphere-ui/index.json) |
| Sci-fi | [Hacking, defusal & cockpit HUD UI](packs/hacking-cockpit-minigame-ui.md) | 32 | [JSON](https://openvfx.ai/assets/hacking-cockpit-minigame-ui/index.json) |
| Sci-fi | [Master 360 skybox panoramas](packs/skybox-master-backgrounds.md) | 12 | [JSON](https://openvfx.ai/assets/skybox-master-backgrounds/index.json) |
| Sci-fi | [Modular battle mechs, drones & airship sprites](packs/mecha-modular-vehicle-sprites.md) | 310 | [JSON](https://openvfx.ai/assets/mecha-modular-vehicle-sprites/index.json) |
| Sci-fi | [Neon sci-fi backgrounds](packs/neon-scifi-backgrounds.md) | 4 | [JSON](https://openvfx.ai/assets/neon-scifi-backgrounds/index.json) |
| Sci-fi | [Neon sci-fi icons](packs/neon-scifi-icons.md) | 18 | [JSON](https://openvfx.ai/assets/neon-scifi-icons/index.json) |
| Sci-fi | [PBR sci-fi textures](packs/pbr-scifi-textures.md) | 48 | [JSON](https://openvfx.ai/assets/pbr-scifi-textures/index.json) |
| Sci-fi | [Quantum cyberspace world icons](packs/world-quantum-icons.md) | 16 | [JSON](https://openvfx.ai/assets/world-quantum-icons/index.json) |
| Sci-fi | [Quantum cyberspace world sprites](packs/world-quantum-sprites.md) | 306 | [JSON](https://openvfx.ai/assets/world-quantum-sprites/index.json) |
| Sci-fi | [Quantum cyberspace world UI](packs/world-quantum-ui.md) | 16 | [JSON](https://openvfx.ai/assets/world-quantum-ui/index.json) |
| Sci-fi | [Sci-fi & cyberpunk music](packs/music-scifi-cyberpunk.md) | 12 | [JSON](https://openvfx.ai/assets/music-scifi-cyberpunk/index.json) |
| Sci-fi | [Sci-fi consoles, cryo labs & industrial props](packs/scifi-lab-industrial-console-props.md) | 256 | [JSON](https://openvfx.ai/assets/scifi-lab-industrial-console-props/index.json) |
| Sci-fi | [Security droids, battle mechs & alien sprites](packs/bestiary-droid-mech-alien-sprites.md) | 212 | [JSON](https://openvfx.ai/assets/bestiary-droid-mech-alien-sprites/index.json) |
| Sci-fi | [Shmup starfighters, bullets & boss parts](packs/shmup-starfighter-bullet-sprites.md) | 200 | [JSON](https://openvfx.ai/assets/shmup-starfighter-bullet-sprites/index.json) |
| Simulation | [3D models](packs/simulation-models.md) | 6 | [JSON](https://openvfx.ai/assets/simulation-models/index.json) |
| Simulation | [Backgrounds](packs/simulation-backgrounds.md) | 2 | [JSON](https://openvfx.ai/assets/simulation-backgrounds/index.json) |
| Simulation | [Icons](packs/simulation-icons.md) | 5 | [JSON](https://openvfx.ai/assets/simulation-icons/index.json) |
| Simulation | [Music](packs/simulation-music.md) | 8 | [JSON](https://openvfx.ai/assets/simulation-music/index.json) |
| Simulation | [Sound effects](packs/simulation-sounds.md) | 14 | [JSON](https://openvfx.ai/assets/simulation-sounds/index.json) |
| Simulation | [Sprites](packs/simulation-sprites.md) | 1 | [JSON](https://openvfx.ai/assets/simulation-sprites/index.json) |
| Simulation | [Ancient stone, metal, organic & craft PBR textures](packs/pbr-ancient-exotic-textures.md) | 480 | [JSON](https://openvfx.ai/assets/pbr-ancient-exotic-textures/index.json) |
| Simulation | [Combat, urban, nature & rune surface decals](packs/world-combat-surface-decals.md) | 128 | [JSON](https://openvfx.ai/assets/world-combat-surface-decals/index.json) |
| Simulation | [Combat, urban, rune & nature decals](packs/combat-nature-decals.md) | 64 | [JSON](https://openvfx.ai/assets/combat-nature-decals/index.json) |
| Simulation | [Crafting, factory & economy icons](packs/craft-factory-economy-icons.md) | 128 | [JSON](https://openvfx.ai/assets/craft-factory-economy-icons/index.json) |
| Simulation | [Extended environment decals](packs/environment-decal-textures.md) | 36 | [JSON](https://openvfx.ai/assets/environment-decal-textures/index.json) |
| Simulation | [Extended PBR material textures](packs/pbr-extended-textures.md) | 360 | [JSON](https://openvfx.ai/assets/pbr-extended-textures/index.json) |
| Simulation | [Factory & automation sprites](packs/factory-automation-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/factory-automation-sprites/index.json) |
| Simulation | [Factory logistics & idle tycoon sprites](packs/factory-idle-meta-sprites.md) | 48 | [JSON](https://openvfx.ai/assets/factory-idle-meta-sprites/index.json) |
| Simulation | [Factory, cooking, fishing, v-pet & escape sprites](packs/factory-cooking-fishing-sprites.md) | 125 | [JSON](https://openvfx.ai/assets/factory-cooking-fishing-sprites/index.json) |
| Simulation | [Geology, masonry, fabric & exotic PBR textures](packs/pbr-geology-craft-textures.md) | 480 | [JSON](https://openvfx.ai/assets/pbr-geology-craft-textures/index.json) |
| Simulation | [Greybox prototyping textures](packs/greybox-dev-textures.md) | 12 | [JSON](https://openvfx.ai/assets/greybox-dev-textures/index.json) |
| Simulation | [Isometric city-builder buildings & civic sprites](packs/citybuilder-isometric-sprites.md) | 304 | [JSON](https://openvfx.ai/assets/citybuilder-isometric-sprites/index.json) |
| Simulation | [Master PBR material textures](packs/pbr-master-textures.md) | 288 | [JSON](https://openvfx.ai/assets/pbr-master-textures/index.json) |
| Simulation | [Modern, military, sci-fi & fantasy vehicle sprites](packs/modern-scifi-fantasy-vehicle-sprites.md) | 196 | [JSON](https://openvfx.ai/assets/modern-scifi-fantasy-vehicle-sprites/index.json) |
| Simulation | [NPCs, pets, mounts, vehicles & mechs](packs/npc-mount-vehicle-sprites.md) | 90 | [JSON](https://openvfx.ai/assets/npc-mount-vehicle-sprites/index.json) |
| Simulation | [PBR architectural textures](packs/pbr-arch-textures.md) | 120 | [JSON](https://openvfx.ai/assets/pbr-arch-textures/index.json) |
| Simulation | [Racing & sports music](packs/music-racing-sports.md) | 12 | [JSON](https://openvfx.ai/assets/music-racing-sports/index.json) |
| Simulation | [Shader utility textures & LUTs](packs/shader-utility-textures.md) | 64 | [JSON](https://openvfx.ai/assets/shader-utility-textures/index.json) |
| Simulation | [Stone, metal, hardwood & textile PBR textures](packs/pbr-stone-metal-wood-craft-textures.md) | 360 | [JSON](https://openvfx.ai/assets/pbr-stone-metal-wood-craft-textures/index.json) |
| Simulation | [Surface decal textures](packs/surface-decals.md) | 16 | [JSON](https://openvfx.ai/assets/surface-decals/index.json) |
| Simulation | [Vector isometric style kit icons](packs/style-vectoriso-icons.md) | 16 | [JSON](https://openvfx.ai/assets/style-vectoriso-icons/index.json) |
| Simulation | [Vector isometric style kit sprites](packs/style-vectoriso-sprites.md) | 50 | [JSON](https://openvfx.ai/assets/style-vectoriso-sprites/index.json) |
| Simulation | [Vector isometric style kit UI](packs/style-vectoriso-ui.md) | 16 | [JSON](https://openvfx.ai/assets/style-vectoriso-ui/index.json) |
| Simulation | [Vehicles & craft sprites](packs/vehicle-craft-sprites.md) | 60 | [JSON](https://openvfx.ai/assets/vehicle-craft-sprites/index.json) |
| Simulation | [World biome & niche PBR material textures](packs/pbr-world-biome-textures.md) | 432 | [JSON](https://openvfx.ai/assets/pbr-world-biome-textures/index.json) |
| Strategy | [3D models](packs/strategy-models.md) | 2 | [JSON](https://openvfx.ai/assets/strategy-models/index.json) |
| Strategy | [Icons](packs/strategy-icons.md) | 12 | [JSON](https://openvfx.ai/assets/strategy-icons/index.json) |
| Strategy | [Music](packs/strategy-music.md) | 2 | [JSON](https://openvfx.ai/assets/strategy-music/index.json) |
| Strategy | [4X hex tiles, map units, castles & warships](packs/strategy-4x-hex-unit-sprites.md) | 136 | [JSON](https://openvfx.ai/assets/strategy-4x-hex-unit-sprites/index.json) |
| Strategy | [4X strategy banners, yields & tech icons](packs/strategy-4x-banner-tech-icons.md) | 64 | [JSON](https://openvfx.ai/assets/strategy-4x-banner-tech-icons/index.json) |
| Strategy | [Achievement crests, ranks & map marker icons](packs/achievement-map-marker-icons.md) | 288 | [JSON](https://openvfx.ai/assets/achievement-map-marker-icons/index.json) |
| Strategy | [Chess, mahjong, domino & tarot sprites](packs/chess-mahjong-tarot-sprites.md) | 272 | [JSON](https://openvfx.ai/assets/chess-mahjong-tarot-sprites/index.json) |
| Strategy | [Crafting materials & economy icons](packs/crafting-economy-icons.md) | 60 | [JSON](https://openvfx.ai/assets/crafting-economy-icons/index.json) |
| Strategy | [Extended TCG card frames & backs](packs/card-frame-ui.md) | 20 | [JSON](https://openvfx.ai/assets/card-frame-ui/index.json) |
| Strategy | [Faction crests, ranks & quest emblem icons](packs/strategy-faction-quest-emblem-icons.md) | 224 | [JSON](https://openvfx.ai/assets/strategy-faction-quest-emblem-icons/index.json) |
| Strategy | [Faction heraldry, ranks & tech-tree icons](packs/heraldry-ranks-tech-icons.md) | 128 | [JSON](https://openvfx.ai/assets/heraldry-ranks-tech-icons/index.json) |
| Strategy | [Hollow TCG rarity border frames](packs/tcg-rarity-frame-ui.md) | 6 | [JSON](https://openvfx.ai/assets/tcg-rarity-frame-ui/index.json) |
| Strategy | [Playing card suits, pips & tarot frames](packs/playing-card-tarot-ui.md) | 80 | [JSON](https://openvfx.ai/assets/playing-card-tarot-ui/index.json) |
| Strategy | [Strategy & historical music](packs/music-strategy-historical.md) | 12 | [JSON](https://openvfx.ai/assets/music-strategy-historical/index.json) |
| Strategy | [Strategy tech & badge icons](packs/strategy-tech-icons.md) | 60 | [JSON](https://openvfx.ai/assets/strategy-tech-icons/index.json) |
| Strategy | [Tabletop card art sprites](packs/tabletop-parlor-sprites.md) | 20 | [JSON](https://openvfx.ai/assets/tabletop-parlor-sprites/index.json) |
| Strategy | [Tabletop card UI elements](packs/tabletop-parlor-ui.md) | 12 | [JSON](https://openvfx.ai/assets/tabletop-parlor-ui/index.json) |
| Strategy | [Tabletop parlor backgrounds](packs/tabletop-parlor-backgrounds.md) | 4 | [JSON](https://openvfx.ai/assets/tabletop-parlor-backgrounds/index.json) |
| Strategy | [Tabletop parlor icons](packs/tabletop-parlor-icons.md) | 7 | [JSON](https://openvfx.ai/assets/tabletop-parlor-icons/index.json) |
| Strategy | [TCG standalone card illustrations](packs/tcg-card-illustration-sprites.md) | 90 | [JSON](https://openvfx.ai/assets/tcg-card-illustration-sprites/index.json) |
| Strategy | [Themed TCG card frames & backs](packs/tcg-themed-card-ui.md) | 16 | [JSON](https://openvfx.ai/assets/tcg-themed-card-ui/index.json) |
| Strategy | [Tower defense towers, creeps & projectiles](packs/tower-defense-kit-sprites.md) | 172 | [JSON](https://openvfx.ai/assets/tower-defense-kit-sprites/index.json) |

## Licenses

Ant Games dedicates every asset in this catalog to the public domain under [CC0 1.0 Universal](LICENSE.txt). You can use, modify and redistribute the files, including commercially, without giving credit. See the [Ant Games dedication](NOTICE.txt) and [CC0 summary](https://creativecommons.org/publicdomain/zero/1.0/).

The command-line tool keeps its [MIT license](tools/LICENSE).
