// SPDX-License-Identifier: MIT
/**
 * OpenAssets keyword-driven search engine and FNV-1a split index (k/v1/).
 * Pure ESM, zero dependencies: runs identically in Node.js and browsers.
 */

export const FIND_FORMAT = 1;
export const WEAK_P = 0.5;
export const DEFAULT_BUCKETS = 32;
export const DEFAULT_PAGE_SIZE = 100;

/**
 * FNV-1a 32-bit hash modulo `buckets` (shared wire contract with openvfx.ai/assets).
 * @param {string} token
 * @param {number} [buckets=32]
 * @returns {number}
 */
export function bucketOf(token, buckets = DEFAULT_BUCKETS) {
  const s = String(token);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % buckets;
}

/**
 * Rich English + 10-language (en, zh, es, ja, ko, pt, fr, de, ru, ar) game-dev synonym map.
 * Keys are lowercase normalized terms; values are canonical English catalog/filter tokens.
 */
export const SYNONYMS = Object.freeze({
  // --- English aliases & game-dev jargon ---
  sfx: ['sound', 'audio'],
  se: ['sound'],
  fx: ['sound'],
  noise: ['sound'],
  audio: ['sound', 'music'],
  bgm: ['music'],
  ost: ['music'],
  soundtrack: ['music'],
  song: ['music'],
  track: ['music'],
  melody: ['music'],
  tune: ['music'],
  '3d': ['model'],
  mesh: ['model'],
  gltf: ['model'],
  lowpoly: ['low-poly', 'model'],
  '2d': ['sprite'],
  char: ['character', 'sprite'],
  avatar: ['portrait'],
  headshot: ['portrait'],
  bg: ['background'],
  backdrop: ['background'],
  wallpaper: ['background'],
  scenery: ['background', 'landscape'],
  skybox: ['background', 'sky'],
  hud: ['ui'],
  gui: ['ui'],
  interface: ['ui'],
  panel: ['ui'],
  menu: ['ui'],
  mat: ['texture', 'material'],
  material: ['texture'],
  surface: ['texture'],
  pbr: ['texture'],
  badge: ['icon'],
  emblem: ['icon'],
  pickup: ['icon', 'coin'],
  loot: ['coin', 'chest', 'gem'],
  scifi: ['sci-fi'],
  cyber: ['sci-fi', 'cyberpunk'],
  futuristic: ['sci-fi'],
  rpg: ['fantasy', 'medieval'],
  magic: ['fantasy'],
  magical: ['fantasy'],
  spooky: ['horror'],
  scary: ['horror'],
  creepy: ['horror'],
  toon: ['cartoon'],
  pixelated: ['pixel'],
  '8bit': ['pixel', 'arcade'],
  '16bit': ['pixel', 'arcade'],
  cutout: ['transparent'],
  alpha: ['transparent'],
  seamless: ['loop'],
  looping: ['loop'],
  loopable: ['loop'],
  anim: ['animated'],
  rigged: ['animated'],
  boom: ['explosion', 'blast'],
  explode: ['explosion'],
  bomb: ['explosion'],
  grenade: ['explosion'],
  kaboom: ['explosion'],
  money: ['coin', 'gold'],
  currency: ['coin', 'gold'],
  treasure: ['chest', 'coin', 'gold'],
  jewel: ['gem', 'crystal'],
  diamond: ['gem', 'crystal'],
  ruby: ['red', 'gem'],
  sapphire: ['blue', 'gem'],
  emerald: ['green', 'gem'],
  elixir: ['potion'],
  flask: ['potion'],
  bottle: ['potion'],
  heal: ['potion', 'heart'],
  health: ['potion', 'heart'],
  hp: ['potion', 'heart'],
  mana: ['potion'],
  blade: ['sword'],
  greatsword: ['sword'],
  dagger: ['sword', 'weapon'],
  axe: ['weapon'],
  gun: ['turret', 'cannon', 'weapon'],
  blaster: ['laser', 'weapon'],
  armor: ['armour', 'shield'],
  buckler: ['shield'],
  keep: ['castle'],
  fortress: ['castle'],
  fort: ['castle'],
  wyrm: ['dragon'],
  beast: ['monster', 'creature'],
  foe: ['enemy', 'monster'],
  mob: ['enemy', 'monster'],
  warrior: ['knight'],
  mage: ['mystic', 'wizard'],
  bot: ['robot'],
  mech: ['robot'],
  droid: ['robot'],
  spaceship: ['starship', 'ship'],
  rocket: ['starship', 'ship'],
  woods: ['forest', 'tree'],
  jungle: ['forest', 'tree'],
  ocean: ['sea', 'water'],
  lake: ['pond', 'water'],
  snow: ['ice', 'winter', 'frost'],
  frozen: ['ice', 'frost'],
  icy: ['ice', 'frost'],
  flame: ['fire'],
  fiery: ['fire'],
  blaze: ['fire'],
  thunder: ['lightning'],
  electric: ['lightning'],
  toxic: ['poison'],
  crimson: ['red'],
  scarlet: ['red'],
  azure: ['blue'],
  cobalt: ['blue'],
  cyan: ['teal', 'blue'],
  golden: ['gold', 'yellow'],
  amber: ['orange', 'gold'],
  violet: ['purple'],
  magenta: ['pink', 'purple'],
  gray: ['grey'],

  // --- Chinese (zh) ---
  爆炸: ['explosion'],
  爆: ['explosion'],
  金币: ['coin', 'gold'],
  硬币: ['coin'],
  钱币: ['coin'],
  宝箱: ['chest', 'treasure'],
  宝石: ['gem'],
  水晶: ['crystal', 'gem'],
  皇冠: ['crown'],
  王冠: ['crown'],
  药水: ['potion'],
  药剂: ['potion'],
  血瓶: ['red', 'potion'],
  蓝瓶: ['blue', 'potion'],
  剑: ['sword'],
  宝剑: ['sword'],
  大剑: ['sword'],
  刀: ['sword', 'blade'],
  武器: ['weapon'],
  盾: ['shield'],
  盾牌: ['shield'],
  盔甲: ['armour'],
  护甲: ['armour'],
  骑士: ['knight'],
  狐狸: ['fox'],
  青蛙: ['frog'],
  熊: ['bear'],
  鸟: ['bird'],
  龙: ['dragon'],
  鹿: ['stag'],
  怪物: ['monster'],
  敌人: ['enemy'],
  机器人: ['robot'],
  炮塔: ['turret'],
  大炮: ['cannon'],
  激光: ['laser'],
  星球: ['planet'],
  行星: ['planet'],
  太空: ['space'],
  宇宙: ['space'],
  飞船: ['starship', 'ship'],
  城堡: ['castle'],
  森林: ['forest'],
  树: ['tree'],
  花: ['flower'],
  星星: ['star'],
  星: ['star'],
  钥匙: ['key'],
  爱心: ['heart'],
  心: ['heart'],
  火: ['fire'],
  火焰: ['fire'],
  冰: ['ice', 'frost'],
  冰霜: ['ice', 'frost'],
  闪电: ['lightning'],
  雷: ['lightning'],
  水: ['water'],
  海洋: ['sea'],
  木头: ['wood'],
  石头: ['stone'],
  食物: ['food'],
  水果: ['fruit'],
  动物: ['animal'],
  角色: ['character'],
  建筑: ['building'],
  战斗: ['battle'],
  像素: ['pixel'],
  卡通: ['cartoon'],
  手绘: ['painted'],
  低模: ['low-poly'],
  音效: ['sound'],
  声音: ['sound'],
  音乐: ['music'],
  配乐: ['music'],
  背景音乐: ['music'],
  背景: ['background'],
  场景: ['background'],
  图标: ['icon'],
  模型: ['model'],
  三维: ['model'],
  精灵: ['sprite'],
  贴图: ['texture'],
  材质: ['texture'],
  头像: ['portrait'],
  肖像: ['portrait'],
  立绘: ['portrait', 'sprite'],
  界面: ['ui'],
  科幻: ['sci-fi'],
  奇幻: ['fantasy'],
  魔幻: ['fantasy'],
  休闲: ['casual'],
  冒险: ['adventure'],
  策略: ['strategy'],
  恐怖: ['horror'],
  模拟: ['simulation'],
  街机: ['arcade'],
  透明: ['transparent'],
  抠图: ['transparent'],
  动画: ['animated'],
  循环: ['loop'],
  红色: ['red'],
  红: ['red'],
  蓝色: ['blue'],
  蓝: ['blue'],
  绿色: ['green'],
  绿: ['green'],
  黄色: ['yellow'],
  黄: ['yellow'],
  金色: ['gold'],
  金: ['gold'],
  紫色: ['purple'],
  紫: ['purple'],
  粉色: ['pink'],
  白色: ['white'],
  黑色: ['black'],
  青色: ['teal'],
  橙色: ['orange'],

  // --- Spanish (es) ---
  explosión: ['explosion'],
  moneda: ['coin'],
  oro: ['gold', 'coin'],
  poción: ['potion'],
  pocion: ['potion'],
  espada: ['sword'],
  escudo: ['shield'],
  zorro: ['fox'],
  rana: ['frog'],
  oso: ['bear'],
  dragón: ['dragon'],
  caballero: ['knight'],
  castillo: ['castle'],
  torreta: ['turret'],
  planeta: ['planet'],
  espacio: ['space'],
  bosque: ['forest'],
  árbol: ['tree'],
  arbol: ['tree'],
  estrella: ['star'],
  gema: ['gem'],
  cofre: ['chest'],
  llave: ['key'],
  corazón: ['heart'],
  corazon: ['heart'],
  fuego: ['fire'],
  hielo: ['ice'],
  píxel: ['pixel'],
  sonido: ['sound'],
  música: ['music'],
  musica: ['music'],
  fondo: ['background'],
  ícono: ['icon'],
  icono: ['icon'],
  modelo: ['model'],
  textura: ['texture'],
  retrato: ['portrait'],
  interfaz: ['ui'],
  fantasía: ['fantasy'],
  fantasia: ['fantasy'],
  terror: ['horror'],
  aventura: ['adventure'],
  estrategia: ['strategy'],
  simulación: ['simulation'],
  simulacion: ['simulation'],
  transparente: ['transparent'],
  animado: ['animated'],
  bucle: ['loop'],
  rojo: ['red'],
  roja: ['red'],
  azul: ['blue'],
  verde: ['green'],
  amarillo: ['yellow'],
  amarilla: ['yellow'],
  morado: ['purple'],
  morada: ['purple'],
  blanco: ['white'],
  blanca: ['white'],
  negro: ['black'],
  negra: ['black'],

  // --- Japanese (ja) ---
  爆発: ['explosion'],
  コイン: ['coin'],
  金貨: ['coin', 'gold'],
  ポーション: ['potion'],
  回復薬: ['potion'],
  剣: ['sword'],
  盾: ['shield'],
  狐: ['fox'],
  キツネ: ['fox'],
  カエル: ['frog'],
  ドラゴン: ['dragon'],
  騎士: ['knight'],
  城: ['castle'],
  タレット: ['turret'],
  ロボット: ['robot'],
  惑星: ['planet'],
  森: ['forest'],
  木: ['tree'],
  宝石: ['gem'],
  鍵: ['key'],
  炎: ['fire'],
  ピクセル: ['pixel'],
  ドット絵: ['pixel'],
  効果音: ['sound'],
  サウンド: ['sound'],
  音楽: ['music'],
  アイコン: ['icon'],
  モデル: ['model'],
  スプライト: ['sprite'],
  テクスチャ: ['texture'],
  ポートレート: ['portrait'],
  ファンタジー: ['fantasy'],
  ホラー: ['horror'],
  透過: ['transparent'],
  ループ: ['loop'],
  アニメ: ['animated'],
  赤: ['red'],
  青: ['blue'],
  緑: ['green'],

  // --- Korean (ko) ---
  폭발: ['explosion'],
  코인: ['coin'],
  동전: ['coin'],
  금화: ['coin', 'gold'],
  포션: ['potion'],
  물약: ['potion'],
  검: ['sword'],
  칼: ['sword'],
  방패: ['shield'],
  여우: ['fox'],
  개구리: ['frog'],
  곰: ['bear'],
  드래곤: ['dragon'],
  용: ['dragon'],
  기사: ['knight'],
  성: ['castle'],
  포탑: ['turret'],
  로봇: ['robot'],
  행성: ['planet'],
  우주: ['space'],
  숲: ['forest'],
  나무: ['tree'],
  별: ['star'],
  보석: ['gem'],
  열쇠: ['key'],
  불: ['fire'],
  얼음: ['ice'],
  픽셀: ['pixel'],
  효과음: ['sound'],
  사운드: ['sound'],
  음악: ['music'],
  배경: ['background'],
  아이콘: ['icon'],
  모델: ['model'],
  스프라이트: ['sprite'],
  텍스처: ['texture'],
  초상화: ['portrait'],
  판타지: ['fantasy'],
  공포: ['horror'],
  투명: ['transparent'],
  루프: ['loop'],
  애니메이션: ['animated'],
  빨간: ['red'],
  파란: ['blue'],
  초록: ['green'],

  // --- Portuguese (pt) ---
  explosão: ['explosion'],
  explosao: ['explosion'],
  moeda: ['coin'],
  ouro: ['gold', 'coin'],
  poção: ['potion'],
  pocao: ['potion'],
  raposa: ['fox'],
  sapo: ['frog'],
  urso: ['bear'],
  dragão: ['dragon'],
  dragao: ['dragon'],
  cavaleiro: ['knight'],
  castelo: ['castle'],
  torre: ['turret', 'tower'],
  robô: ['robot'],
  robo: ['robot'],
  floresta: ['forest'],
  árvore: ['tree'],
  arvore: ['tree'],
  estrela: ['star'],
  baú: ['chest'],
  bau: ['chest'],
  chave: ['key'],
  coração: ['heart'],
  coracao: ['heart'],
  fogo: ['fire'],
  gelo: ['ice'],
  som: ['sound'],
  fundo: ['background'],
  ícone: ['icon'],
  icone: ['icon'],
  vermelho: ['red'],
  vermelha: ['red'],
  amarelo: ['yellow'],
  amarela: ['yellow'],
  roxo: ['purple'],
  roxa: ['purple'],
  branco: ['white'],
  branca: ['white'],
  preto: ['black'],
  preta: ['black'],

  // --- French (fr) ---
  pièce: ['coin'],
  piece: ['coin'],
  doré: ['gold'],
  épée: ['sword'],
  epee: ['sword'],
  bouclier: ['shield'],
  renard: ['fox'],
  grenouille: ['frog'],
  ours: ['bear'],
  chevalier: ['knight'],
  château: ['castle'],
  chateau: ['castle'],
  tourelle: ['turret'],
  planète: ['planet'],
  planete: ['planet'],
  espace: ['space'],
  forêt: ['forest'],
  foret: ['forest'],
  arbre: ['tree'],
  étoile: ['star'],
  etoile: ['star'],
  gemme: ['gem'],
  coffre: ['chest'],
  clé: ['key'],
  coeur: ['heart'],
  cœur: ['heart'],
  feu: ['fire'],
  glace: ['ice'],
  bruitage: ['sound'],
  musique: ['music'],
  fond: ['background'],
  icône: ['icon'],
  modèle: ['model'],
  modele: ['model'],
  fantaisie: ['fantasy'],
  horreur: ['horror'],
  boucle: ['loop'],
  animé: ['animated'],
  rouge: ['red'],
  bleu: ['blue'],
  bleue: ['blue'],
  vert: ['green'],
  verte: ['green'],
  jaune: ['yellow'],
  blanc: ['white'],
  blanche: ['white'],
  noir: ['black'],
  noire: ['black'],

  // --- German (de) ---
  münze: ['coin'],
  munze: ['coin'],
  muenze: ['coin'],
  trank: ['potion'],
  heiltrank: ['red', 'potion'],
  schwert: ['sword'],
  schild: ['shield'],
  fuchs: ['fox'],
  frosch: ['frog'],
  bär: ['bear'],
  baer: ['bear'],
  drache: ['dragon'],
  ritter: ['knight'],
  burg: ['castle'],
  schloss: ['castle'],
  geschütz: ['turret'],
  geschutz: ['turret'],
  weltraum: ['space'],
  wald: ['forest'],
  baum: ['tree'],
  stern: ['star'],
  edelstein: ['gem'],
  truhe: ['chest'],
  schlüssel: ['key'],
  schlussel: ['key'],
  herz: ['heart'],
  feuer: ['fire'],
  eis: ['ice'],
  geräusch: ['sound'],
  gerausch: ['sound'],
  ton: ['sound'],
  musik: ['music'],
  hintergrund: ['background'],
  symbol: ['icon'],
  modell: ['model'],
  textur: ['texture'],
  porträt: ['portrait'],
  portrat: ['portrait'],
  abenteuer: ['adventure'],
  strategie: ['strategy'],
  schleife: ['loop'],
  animiert: ['animated'],
  rot: ['red'],
  rote: ['red'],
  blau: ['blue'],
  blaue: ['blue'],
  grün: ['green'],
  grüne: ['green'],
  grun: ['green'],
  gelb: ['yellow'],
  gelbe: ['yellow'],
  lila: ['purple'],
  weiß: ['white'],
  weiss: ['white'],
  schwarz: ['black'],
  schwarze: ['black'],

  // --- Russian (ru) ---
  взрыв: ['explosion'],
  монета: ['coin'],
  золото: ['gold', 'coin'],
  зелье: ['potion'],
  меч: ['sword'],
  щит: ['shield'],
  лиса: ['fox'],
  лис: ['fox'],
  лягушка: ['frog'],
  медведь: ['bear'],
  дракон: ['dragon'],
  рыцарь: ['knight'],
  замок: ['castle'],
  турель: ['turret'],
  робот: ['robot'],
  планета: ['planet'],
  космос: ['space'],
  лес: ['forest'],
  дерево: ['tree'],
  звезда: ['star'],
  самоцвет: ['gem'],
  сундук: ['chest'],
  ключ: ['key'],
  сердце: ['heart'],
  огонь: ['fire'],
  лед: ['ice'],
  пиксель: ['pixel'],
  звук: ['sound'],
  музыка: ['music'],
  фон: ['background'],
  иконка: ['icon'],
  модель: ['model'],
  спрайт: ['sprite'],
  текстура: ['texture'],
  портрет: ['portrait'],
  интерфейс: ['ui'],
  фэнтези: ['fantasy'],
  фантастика: ['sci-fi'],
  хоррор: ['horror'],
  прозрачный: ['transparent'],
  прозрачная: ['transparent'],
  цикл: ['loop'],
  анимация: ['animated'],
  красный: ['red'],
  красная: ['red'],
  синий: ['blue'],
  синяя: ['blue'],
  зеленый: ['green'],
  зеленая: ['green'],
  желтый: ['yellow'],
  желтая: ['yellow'],

  // --- Arabic (ar) ---
  انفجار: ['explosion'],
  عملة: ['coin'],
  ذهب: ['gold', 'coin'],
  جرعة: ['potion'],
  سيف: ['sword'],
  درع: ['shield'],
  ثعلب: ['fox'],
  ضفدع: ['frog'],
  دب: ['bear'],
  تنين: ['dragon'],
  فارس: ['knight'],
  قلعة: ['castle'],
  برج: ['turret', 'tower'],
  روبوت: ['robot'],
  كوكب: ['planet'],
  فضاء: ['space'],
  غابة: ['forest'],
  شجرة: ['tree'],
  نجمة: ['star'],
  جوهرة: ['gem'],
  صندوق: ['chest'],
  مفتاح: ['key'],
  قلب: ['heart'],
  نار: ['fire'],
  جليد: ['ice'],
  بكسل: ['pixel'],
  صوت: ['sound'],
  موسيقى: ['music'],
  خلفية: ['background'],
  ايقونة: ['icon'],
  أيقونة: ['icon'],
  نموذج: ['model'],
  نسيج: ['texture'],
  خيال: ['fantasy'],
  رعب: ['horror'],
  شفاف: ['transparent'],
  حلقة: ['loop'],
  متحرك: ['animated'],
  احمر: ['red'],
  أحمر: ['red'],
  ازرق: ['blue'],
  أزرق: ['blue'],
  اخضر: ['green'],
  أخضر: ['green'],
});

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'for', 'with', 'on', 'in', 'to', 'by', 'from', 'at', 'is', 'are',
  'asset', 'assets', 'game', 'file', 'files', 'free', 'cc0', 'pack', 'packs',
]);

const TYPE_ALIASES = Object.freeze({
  sprite: 'sprite', sprites: 'sprite',
  icon: 'icon', icons: 'icon',
  model: 'model', models: 'model', '3d': 'model', glb: 'model',
  background: 'background', backgrounds: 'background', bg: 'background', backdrop: 'background',
  portrait: 'portrait', portraits: 'portrait', avatar: 'portrait',
  texture: 'texture', textures: 'texture', material: 'texture',
  ui: 'ui', hud: 'ui', gui: 'ui',
  music: 'music', bgm: 'music', ost: 'music', soundtrack: 'music',
  sound: 'sound', sounds: 'sound', sfx: 'sound',
});

const GENRE_ALIASES = Object.freeze({
  'sci-fi': 'sci-fi', scifi: 'sci-fi',
  fantasy: 'fantasy',
  casual: 'casual',
  adventure: 'adventure',
  strategy: 'strategy',
  horror: 'horror',
  simulation: 'simulation', sim: 'simulation',
  arcade: 'arcade',
});

const FORMAT_ALIASES = Object.freeze({
  png: 'png', webp: 'webp', jpg: 'jpg', jpeg: 'jpg',
  glb: 'glb', mp3: 'mp3', wav: 'wav', ogg: 'ogg',
});

const STYLE_WORDS = new Set([
  'pixel', 'pixelated', 'voxel', 'cartoon', 'toon', 'painted', 'watercolor',
  'storybook', 'low-poly', 'lowpoly', 'isometric', 'retro', 'realistic', 'cyberpunk',
  'minimal', 'flat', 'hand-drawn', 'anime', 'chibi', 'steampunk',
]);

const COLOR_WORDS = Object.freeze({
  red: ['red', 'ruby', 'crimson', 'scarlet'],
  blue: ['blue', 'sapphire', 'azure', 'cobalt'],
  green: ['green', 'emerald', 'lime'],
  yellow: ['yellow', 'gold', 'golden'],
  gold: ['gold', 'golden', 'yellow', 'amber'],
  orange: ['orange', 'amber', 'copper'],
  purple: ['purple', 'violet', 'lavender'],
  pink: ['pink', 'magenta', 'rose'],
  teal: ['teal', 'cyan', 'turquoise', 'aqua'],
  white: ['white', 'cream', 'ivory'],
  black: ['black', 'dark', 'obsidian'],
  brown: ['brown', 'wood', 'wooden'],
  grey: ['grey', 'gray', 'silver', 'steel', 'gunmetal'],
  silver: ['silver', 'steel', 'grey'],
});

const ELEMENT_WORDS = Object.freeze({
  fire: ['fire', 'flame', 'flaming', 'fiery', 'blaze', 'ember', 'lava'],
  ice: ['ice', 'frost', 'frozen', 'winter', 'snow', 'icy'],
  lightning: ['lightning', 'electric', 'thunder', 'spark', 'shock', 'plasma'],
  water: ['water', 'sea', 'ocean', 'pond', 'aqua', 'rain'],
  poison: ['poison', 'toxic', 'venom', 'acid'],
  shadow: ['shadow', 'dark', 'void', 'abyss'],
  holy: ['holy', 'sacred', 'radiant', 'angelic'],
  nature: ['nature', 'forest', 'leaf', 'vine', 'earth'],
});

const MARKS_RE = /[\u0300-\u036f]/g;
const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;
const CJK_SCRIPT_RE = /^[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff]+$/;
const HAS_NON_ASCII = /[^\x00-\x7f]/;

/**
 * Light English stemmer (plurals only, matching OpenVFX conventions).
 * @param {string} w
 * @returns {string}
 */
export function stem(w) {
  if (!w || HAS_NON_ASCII.test(w)) return w;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1);
  }
  return w;
}

function foldAscii(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(MARKS_RE, '')
    .replace(/ß/g, 'ss')
    .replace(/œ/g, 'oe')
    .toLowerCase();
}

function normalizeScriptWord(raw) {
  const s = String(raw ?? '').normalize('NFKC').toLowerCase();
  if (/[\u0400-\u04ff]/.test(s)) return s.replace(/ё/g, 'е');
  if (/[\u0600-\u06ff]/.test(s)) return s.replace(ARABIC_DIACRITICS_RE, '');
  return s;
}

function lookupSynonym(token, synMap) {
  if (!token) return undefined;
  const direct = Object.hasOwn(synMap, token) ? synMap[token] : undefined;
  if (direct) return direct;
  const folded = foldAscii(token);
  if (folded !== token && Object.hasOwn(synMap, folded)) return synMap[folded];
  const stemmed = stem(folded);
  if (stemmed !== folded && Object.hasOwn(synMap, stemmed)) return synMap[stemmed];
  return undefined;
}

/**
 * Segment an unspaced CJK/Japanese run greedily using longest-match dictionary keys.
 */
function segmentCjkRun(run, synMap) {
  if (Object.hasOwn(synMap, run)) return [run];
  const parts = [];
  let i = 0;
  while (i < run.length) {
    let matched = '';
    const maxLen = Math.min(6, run.length - i);
    for (let len = maxLen; len >= 1; len--) {
      const sub = run.slice(i, i + len);
      if (Object.hasOwn(synMap, sub)) {
        matched = sub;
        break;
      }
    }
    if (matched) {
      parts.push(matched);
      i += matched.length;
    } else {
      // Collect contiguous unknown chars up to next known match
      let j = i + 1;
      while (j < run.length) {
        let nextKnown = false;
        for (let len = Math.min(4, run.length - j); len >= 1; len--) {
          if (Object.hasOwn(synMap, run.slice(j, j + len))) {
            nextKnown = true;
            break;
          }
        }
        if (nextKnown) break;
        j++;
      }
      parts.push(run.slice(i, j));
      i = j;
    }
  }
  return parts;
}

/**
 * Tokenize arbitrary multilingual text into normalized word runs.
 */
function rawTokens(text, synMap = SYNONYMS) {
  const s = String(text ?? '').normalize('NFKC').trim();
  if (!s) return [];
  // Keep hyphenated game terms like sci-fi and low-poly intact as well as script runs
  const matches = s.match(
    /[a-zA-Z0-9\u00c0-\u024f]+(?:-[a-zA-Z0-9\u00c0-\u024f]+)*|[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff]+|[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]+|[\u0400-\u04ff0-9]+|[\u0600-\u06ff\u064b-\u065f0-9]+/g
  ) ?? [];
  const out = [];
  for (const m of matches) {
    const norm = normalizeScriptWord(m);
    if (!norm) continue;
    if (CJK_SCRIPT_RE.test(norm)) {
      out.push(...segmentCjkRun(norm, synMap));
    } else {
      out.push(norm);
    }
  }
  return out;
}

function normalizePhrase(text) {
  return foldAscii(String(text ?? '').normalize('NFKC'))
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function mergeSynonyms(extra) {
  if (!extra || typeof extra !== 'object') return SYNONYMS;
  const merged = { ...SYNONYMS };
  for (const [k, v] of Object.entries(extra)) {
    const key = normalizeScriptWord(k);
    if (!key) continue;
    const list = Array.isArray(v) ? v.map(String) : [String(v)];
    merged[key] = merged[key] ? [...new Set([...merged[key], ...list])] : list;
  }
  return merged;
}

/**
 * Parse a natural-language (multilingual) query into inferred filters + subject tokens.
 * @param {string} query
 * @param {{ synonyms?: Record<string, string[]> }} [opts]
 */
export function parseQuery(query, opts = {}) {
  const raw = String(query ?? '').trim();
  const synMap = mergeSynonyms(opts.synonyms);
  const phrase = normalizePhrase(raw);
  const filters = {};
  const subjectTerms = [];
  const seenSubject = new Set();

  // Handle two-word genre phrase "sci fi" before splitting
  const preNormalized = raw.replace(/\bsci\s+fi\b/gi, 'sci-fi').replace(/\blow\s+poly\b/gi, 'low-poly');
  const pieces = rawTokens(preNormalized, synMap);

  const addSubject = (rawPiece, canonical, expansions, isTranslated) => {
    const key = canonical || rawPiece;
    if (!key || STOP_WORDS.has(key) || seenSubject.has(key)) return;
    seenSubject.add(key);
    subjectTerms.push({
      raw: rawPiece,
      canonical: key,
      expansions: [...new Set(expansions.filter(Boolean))],
      translated: Boolean(isTranslated),
    });
  };

  for (const piece of pieces) {
    const folded = HAS_NON_ASCII.test(piece) ? piece : foldAscii(piece);
    if (!folded || STOP_WORDS.has(folded)) continue;

    // Check direct synonym mapping (handles multilingual + English aliases)
    const synTargets = lookupSynonym(piece, synMap);
    const isNonAscii = HAS_NON_ASCII.test(piece);

    // Candidate English tokens to inspect for inferred filters
    const candidates = synTargets ? [...synTargets] : [folded, stem(folded)];
    let consumedAsFilter = false;

    for (const c of candidates) {
      const cf = foldAscii(c);
      if (Object.hasOwn(GENRE_ALIASES, cf)) {
        if (!filters.genre) filters.genre = GENRE_ALIASES[cf];
        consumedAsFilter = true;
      } else if (Object.hasOwn(TYPE_ALIASES, cf) && cf !== 'glb') {
        if (!filters.type) filters.type = TYPE_ALIASES[cf];
        consumedAsFilter = true;
      } else if (Object.hasOwn(FORMAT_ALIASES, cf)) {
        if (!filters.format) filters.format = FORMAT_ALIASES[cf];
        if (cf === 'glb' && !filters.type) filters.type = 'model';
        consumedAsFilter = true;
      } else if (cf === 'transparent') {
        filters.transparent = true;
        consumedAsFilter = true;
      } else if (cf === 'animated') {
        filters.animated = true;
        consumedAsFilter = true;
      } else if (cf === 'loop') {
        filters.loop = true;
        consumedAsFilter = true;
      } else if (STYLE_WORDS.has(cf)) {
        if (!filters.style) filters.style = cf === 'lowpoly' ? 'low-poly' : cf === 'pixelated' ? 'pixel' : cf === 'toon' ? 'cartoon' : cf;
        consumedAsFilter = true;
      } else if (Object.hasOwn(COLOR_WORDS, cf)) {
        if (!filters.color) filters.color = cf;
        consumedAsFilter = true;
      } else if (Object.hasOwn(ELEMENT_WORDS, cf)) {
        if (!filters.element) filters.element = cf;
        consumedAsFilter = true;
      }
    }

    // If a multilingual compound mapped to multiple targets (e.g. 血瓶 -> ['red', 'potion']),
    // keep any non-filter targets as subject tokens!
    if (synTargets) {
      const subjectTargets = synTargets.filter((t) => {
        const tf = foldAscii(t);
        return (
          !Object.hasOwn(GENRE_ALIASES, tf) &&
          !Object.hasOwn(TYPE_ALIASES, tf) &&
          !Object.hasOwn(FORMAT_ALIASES, tf) &&
          tf !== 'transparent' &&
          tf !== 'animated' &&
          tf !== 'loop' &&
          !STYLE_WORDS.has(tf) &&
          !Object.hasOwn(COLOR_WORDS, tf) &&
          !Object.hasOwn(ELEMENT_WORDS, tf)
        );
      });
      if (subjectTargets.length > 0) {
        if (isNonAscii) {
          for (const st of subjectTargets) {
            const stStem = stem(foldAscii(st));
            const extraExp = lookupSynonym(stStem, synMap) ?? [];
            addSubject(piece, stStem, [stStem, ...extraExp.map((x) => stem(foldAscii(x)))], true);
          }
        } else {
          const baseStem = stem(folded);
          addSubject(piece, baseStem, subjectTargets.map((x) => stem(foldAscii(x))), false);
        }
        continue;
      }
    }

    if (consumedAsFilter) continue;

    // Regular subject token
    if (isNonAscii) {
      addSubject(piece, piece, [], false);
    } else {
      const baseStem = stem(folded);
      const exps = [];
      if (folded.includes('-')) {
        for (const sub of folded.split('-')) {
          if (sub && !STOP_WORDS.has(sub)) exps.push(stem(sub));
        }
      }
      addSubject(piece, baseStem, exps, false);
    }
  }

  // If the user ONLY typed a color or element word (e.g. "red" or "fire") with no other subject or hard filter,
  // treat it as a subject token too so we rank assets matching it directly.
  if (subjectTerms.length === 0 && !filters.type && !filters.genre && !filters.format && !filters.transparent && !filters.loop && !filters.animated) {
    if (filters.element) {
      const el = filters.element;
      addSubject(el, el, ELEMENT_WORDS[el] ?? [], false);
    } else if (filters.color) {
      const col = filters.color;
      addSubject(col, col, COLOR_WORDS[col] ?? [], false);
    } else if (filters.style) {
      const st = filters.style;
      addSubject(st, st, [], false);
    }
  }

  return {
    raw,
    phrase,
    filters,
    tokens: subjectTerms.map((t) => t.canonical),
    terms: subjectTerms,
  };
}

/**
 * Pack an asset object into the 19-element compact row wire format:
 * [id, name, genre, type, format, bytes, url, preview, tags, description,
 *  width, height, alpha, triangles, seconds, bpm, loop, animations, sha256]
 */
export function packAssetRow(asset) {
  return [
    String(asset.id ?? ''),
    String(asset.name ?? ''),
    String(asset.genre ?? ''),
    String(asset.type ?? ''),
    String(asset.format ?? ''),
    Number(asset.bytes ?? 0),
    String(asset.url ?? ''),
    asset.preview ?? null,
    Array.isArray(asset.tags) ? asset.tags.map(String) : [],
    String(asset.description ?? ''),
    typeof asset.width === 'number' ? asset.width : null,
    typeof asset.height === 'number' ? asset.height : null,
    typeof asset.alpha === 'boolean' ? asset.alpha : null,
    typeof asset.triangles === 'number' ? asset.triangles : null,
    typeof asset.seconds === 'number' ? asset.seconds : null,
    typeof asset.bpm === 'number' ? asset.bpm : null,
    typeof asset.loop === 'boolean' ? asset.loop : null,
    typeof asset.animations === 'number' ? asset.animations : null,
    String(asset.sha256 ?? ''),
  ];
}

/**
 * Unpack a 19-element compact row back into a structured asset object.
 */
export function unpackAssetRow(row) {
  if (!Array.isArray(row)) return row;
  const asset = {
    id: row[0],
    name: row[1],
    genre: row[2],
    type: row[3],
    format: row[4],
    bytes: row[5],
    url: row[6],
    tags: Array.isArray(row[8]) ? row[8] : [],
    description: row[9] ?? '',
    sha256: row[18] ?? '',
  };
  if (row[7] !== null && row[7] !== undefined) asset.preview = row[7];
  if (row[10] !== null && row[10] !== undefined) asset.width = row[10];
  if (row[11] !== null && row[11] !== undefined) asset.height = row[11];
  if (row[12] !== null && row[12] !== undefined) asset.alpha = row[12];
  if (row[13] !== null && row[13] !== undefined) asset.triangles = row[13];
  if (row[14] !== null && row[14] !== undefined) asset.seconds = row[14];
  if (row[15] !== null && row[15] !== undefined) asset.bpm = row[15];
  if (row[16] !== null && row[16] !== undefined) asset.loop = row[16];
  if (row[17] !== null && row[17] !== undefined) asset.animations = row[17];
  return asset;
}

function addTokenWeight(map, key, weight) {
  if (!key) return;
  const prev = map.get(key) ?? 0;
  if (weight > prev) map.set(key, weight);
}

function indexTextField(map, text, weight) {
  const s = foldAscii(text);
  if (!s) return;
  const rawList = s.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  for (const raw of rawList) {
    if (STOP_WORDS.has(raw)) continue;
    addTokenWeight(map, raw, weight);
    const st = stem(raw);
    if (st !== raw) addTokenWeight(map, st, weight);
    if (raw.includes('-')) {
      for (const part of raw.split('-')) {
        if (!part || STOP_WORDS.has(part)) continue;
        addTokenWeight(map, part, weight);
        const pst = stem(part);
        if (pst !== part) addTokenWeight(map, pst, weight);
      }
    }
  }
}

/**
 * Extract weighted token map for a single asset:
 * - id / name: 10 (plus exact phrase keys `=<id>` 100, `=<name>` 30)
 * - tags: 8
 * - genre / type / format (+ boolean trait tokens transparent/loop/animated): 6
 * - description: 3
 * @param {object} asset
 * @returns {Map<string, number>}
 */
export function assetTokenWeights(asset) {
  const map = new Map();
  // Exact phrase keys for O(1) exact ID / name boosts
  const idKey = normalizePhrase(asset.id);
  const nameKey = normalizePhrase(asset.name);
  if (idKey) addTokenWeight(map, `=${idKey}`, 100);
  if (nameKey) addTokenWeight(map, `=${nameKey}`, 30);

  // id & name (weight 10)
  const slugPart = String(asset.id ?? '').split('/').slice(1).join(' ');
  indexTextField(map, slugPart, 10);
  indexTextField(map, asset.name, 10);

  // tags (weight 8)
  if (Array.isArray(asset.tags)) {
    for (const tag of asset.tags) indexTextField(map, tag, 8);
  }

  // genre / type / format (weight 6)
  indexTextField(map, asset.genre, 6);
  indexTextField(map, asset.type, 6);
  indexTextField(map, asset.format, 6);
  if (asset.alpha === true) addTokenWeight(map, 'transparent', 6);
  if (asset.loop === true) addTokenWeight(map, 'loop', 6);
  if (typeof asset.animations === 'number' && asset.animations > 0) addTokenWeight(map, 'animated', 6);

  // description (weight 3)
  indexTextField(map, asset.description, 3);

  return map;
}

/**
 * Compute intrinsic asset quality `q` in [0.5, 1.0] from metadata richness.
 */
export function assetQuality(asset) {
  let q = 0.85;
  if (asset.preview || (typeof asset.seconds === 'number' && asset.seconds > 0)) q += 0.05;
  if (Array.isArray(asset.tags) && asset.tags.length >= 4 && asset.description) q += 0.05;
  if (
    (typeof asset.width === 'number' && asset.width >= 512) ||
    (typeof asset.triangles === 'number' && asset.triangles > 0) ||
    (typeof asset.seconds === 'number' && asset.seconds > 0)
  ) {
    q += 0.05;
  }
  return Math.round(Math.min(1, Math.max(0.5, q)) * 1000) / 1000;
}

/**
 * Build the in-memory split keyword index structures from catalog assets.
 * @param {object[]} assets
 * @param {{ buckets?: number, pageSize?: number }} [opts]
 */
export function buildIndex(assets, opts = {}) {
  const buckets = Number.isInteger(opts.buckets) && opts.buckets > 0 ? opts.buckets : DEFAULT_BUCKETS;
  const pageSize = Number.isInteger(opts.pageSize) && opts.pageSize > 0 ? opts.pageSize : DEFAULT_PAGE_SIZE;
  const list = Array.isArray(assets) ? assets : [];

  const rows = list.map(packAssetRow);
  const postings = new Map();

  for (let idx = 0; idx < list.length; idx++) {
    const weights = assetTokenWeights(list[idx]);
    for (const [token, weight] of weights.entries()) {
      let arr = postings.get(token);
      if (!arr) {
        arr = [];
        postings.set(token, arr);
      }
      arr.push(idx, weight);
    }
  }

  // Partition postings into FNV-1a buckets with deterministically sorted keys
  const bucketMaps = Array.from({ length: buckets }, () => ({}));
  const sortedTokens = [...postings.keys()].sort();
  for (const token of sortedTokens) {
    const b = bucketOf(token, buckets);
    bucketMaps[b][token] = postings.get(token);
  }

  const pages = [];
  for (let i = 0; i < rows.length; i += pageSize) {
    pages.push(rows.slice(i, i + pageSize));
  }

  return {
    format: FIND_FORMAT,
    count: rows.length,
    buckets,
    pageSize,
    rows,
    pages,
    postings,
    bucketMaps,
    keyCount: sortedTokens.length,
  };
}

function compactKey(v) {
  return foldAscii(v).replace(/[^a-z0-9]+/g, '');
}

function resolveEffectiveFilters(parsedFilters, opts = {}) {
  const f = { ...parsedFilters };
  if (opts.type) {
    const t = foldAscii(opts.type);
    f.type = TYPE_ALIASES[t] ?? compactKey(t);
  }
  if (opts.genre) {
    const g = foldAscii(opts.genre);
    f.genre = GENRE_ALIASES[g] ?? g;
  }
  if (opts.format) f.format = foldAscii(opts.format);
  if (opts.transparent) f.transparent = true;
  if (opts.animated) f.animated = true;
  if (opts.loop) f.loop = true;
  if (opts.style) f.style = foldAscii(opts.style);
  if (opts.color) f.color = foldAscii(opts.color);
  if (opts.element) f.element = foldAscii(opts.element);
  return f;
}

function passesHardFilters(asset, filters, opts = {}) {
  if (filters.type && compactKey(asset.type) !== compactKey(filters.type)) return false;
  if (filters.genre && compactKey(asset.genre) !== compactKey(filters.genre)) return false;
  if (filters.format && compactKey(asset.format) !== compactKey(filters.format)) return false;
  if (filters.transparent && asset.alpha !== true) return false;
  if (filters.loop && asset.loop !== true) return false;
  if (filters.animated && !(typeof asset.animations === 'number' && asset.animations > 0)) return false;

  // Optional numeric/technical constraints from CLI
  if (opts['no-draco'] && asset.extensions?.includes('KHR_draco_mesh_compression')) return false;
  if (opts['min-width'] && !(asset.width >= opts['min-width'])) return false;
  if (opts['max-kb'] && asset.bytes > opts['max-kb'] * 1000) return false;
  if (opts['max-triangles'] && !(asset.triangles <= opts['max-triangles'])) return false;
  if (opts['max-seconds'] && !(asset.seconds <= opts['max-seconds'])) return false;
  return true;
}

function hasAnyToken(weightLookup, candidates) {
  let best = 0;
  for (const c of candidates) {
    const w = weightLookup(c);
    if (w > best) best = w;
  }
  return best;
}

/**
 * Evaluate a single candidate asset using a `weightLookup(token) -> number` callback.
 * Shared identically by both `rank()` (in-memory) and `findIndexed()` (split index).
 */
function scoreCandidate(asset, parsed, filters, weightLookup, prefixLookup) {
  const why = [];
  const matchedTokens = [];
  const terms = parsed.terms;
  const exactIdW = parsed.phrase ? weightLookup(`=${parsed.phrase}`) : 0;
  const exactName = parsed.phrase && normalizePhrase(asset.name) === parsed.phrase;
  const exactId = exactIdW >= 100 || (parsed.phrase && normalizePhrase(asset.id) === parsed.phrase);

  // Also check if subject tokens alone exactly equal the asset name (e.g. "fox 3d model" -> name "fox")
  const normName = normalizePhrase(asset.name);
  const subjectPhrase = parsed.tokens.join(' ');
  const exactSubjectName = Boolean(subjectPhrase && normName === subjectPhrase);
  const exactSynName = Boolean(
    !exactSubjectName && terms.length === 1 && normName && terms[0].expansions.includes(normName)
  );

  let rawScore = 0;
  let p = 0;

  if (exactId) {
    p = 1.0;
    rawScore = 100;
    why.push('exact id');
    matchedTokens.push(parsed.phrase);
  } else if (terms.length === 0) {
    // Pure filter query (e.g. "fantasy music", "transparent sprite", or empty query)
    const hasFilter = Boolean(
      filters.type || filters.genre || filters.format || filters.transparent || filters.loop || filters.animated
    );
    if (hasFilter) {
      p = 0.78;
      rawScore = 12;
      if (filters.genre) why.push(`genre:${filters.genre}`);
      if (filters.type) why.push(`type:${filters.type}`);
      if (filters.format) why.push(`format:${filters.format}`);
      if (filters.transparent) why.push('transparent');
      if (filters.loop) why.push('loop');
      if (filters.animated) why.push('animated');
    } else if (!parsed.raw) {
      p = 0.6;
      rawScore = 1;
      why.push('browse');
    } else {
      return null;
    }
  } else {
    let matchedCount = 0;
    let strengthSum = 0;
    let onlySynonym = true;

    for (const term of terms) {
      let bestW = weightLookup(term.canonical);
      let source = bestW > 0 ? 'direct' : '';

      // Prefix fallback (only when in-memory prefixLookup is available and no exact match)
      if (bestW === 0 && prefixLookup && term.canonical.length >= 2 && !HAS_NON_ASCII.test(term.canonical)) {
        const pw = prefixLookup(term.canonical);
        if (pw > 0) {
          bestW = pw * 0.6;
          source = 'prefix';
        }
      }

      // Synonym expansions (0.7x weight per spec; translated CJK/non-ASCII terms count as semantic matches)
      if (term.expansions.length > 0) {
        for (const exp of term.expansions) {
          const ew = weightLookup(exp);
          if (ew > 0) {
            const factor = term.translated ? 0.85 : 0.7;
            const scaled = ew * factor;
            if (scaled > bestW) {
              bestW = scaled;
              source = term.translated ? `i18n:${exp}` : `syn:${exp}`;
            }
          }
        }
      }

      if (bestW > 0) {
        matchedCount++;
        if (source === 'direct' || source.startsWith('i18n:')) onlySynonym = false;
        rawScore += bestW;
        strengthSum += Math.min(1, bestW / 10);
        matchedTokens.push(term.canonical);
        const fieldLabel = bestW >= 9.5 ? 'name' : bestW >= 7.5 ? 'tag' : bestW >= 5.5 ? 'meta' : 'desc';
        why.push(source === 'direct' ? `${term.canonical}(${fieldLabel})` : `${term.raw}->${source}(${bestW.toFixed(1)})`);
      }
    }

    if (matchedCount === 0) return null;

    const coverage = matchedCount / terms.length;
    const avgStrength = strengthSum / terms.length;
    p = 0.14 + 0.76 * (0.4 * coverage + 0.6 * avgStrength) * (0.35 + 0.65 * coverage);

    if (exactName || exactSubjectName) {
      p = Math.max(p, 0.96);
      rawScore += 30;
      why.unshift('exact name');
    } else if (onlySynonym && terms.length > 0) {
      p *= 0.92;
      if (exactSynName) rawScore += 5;
    }
  }

  // Soft modifiers: style, color, element
  const isAudio = asset.type === 'music' || asset.type === 'sound';
  if (filters.style) {
    const styleCandidates = [filters.style, ...(filters.style === 'low-poly' ? ['low', 'poly'] : [])];
    const sw = hasAnyToken(weightLookup, styleCandidates);
    if (sw > 0) {
      p = Math.min(0.98, p + 0.05);
      rawScore += sw * 0.5;
      why.push(`style:${filters.style}`);
    } else {
      // Unmatched art style (e.g. "pixel castle" when no pixel art exists) -> weak match.
      // Visual assets still outrank audio when a visual art style was requested.
      p *= isAudio ? 0.35 : 0.45;
      why.push(`style-miss:${filters.style}`);
    }
  }

  if (filters.color && !parsed.tokens.includes(filters.color)) {
    const cw = hasAnyToken(weightLookup, COLOR_WORDS[filters.color] ?? [filters.color]);
    if (cw > 0) {
      p = Math.min(0.98, p + 0.06);
      rawScore += cw * 0.5;
      why.push(`color:${filters.color}`);
    } else {
      p *= isAudio ? 0.55 : 0.65;
      why.push(`color-miss:${filters.color}`);
    }
  }

  if (filters.element && !parsed.tokens.includes(filters.element)) {
    const ew = hasAnyToken(weightLookup, ELEMENT_WORDS[filters.element] ?? [filters.element]);
    if (ew > 0) {
      p = Math.min(0.98, p + 0.06);
      rawScore += ew * 0.5;
      why.push(`element:${filters.element}`);
    } else {
      p *= 0.6;
      why.push(`element-miss:${filters.element}`);
    }
  }

  p = Math.round(Math.min(1, Math.max(0, p)) * 1000) / 1000;
  const q = assetQuality(asset);
  const score = Math.round(p * q * 10000) / 10000;
  const weak = p < WEAK_P;

  return {
    id: asset.id,
    asset,
    p,
    q,
    score,
    weak,
    why,
    matchedTokens,
    _exact: exactId ? 2 : (exactName || exactSubjectName) ? 1 : 0,
    _rawScore: rawScore,
  };
}

function sortAndFinalize(candidates, parsed, filters, limit) {
  candidates.sort((a, b) =>
    b._exact - a._exact ||
    b.score - a.score ||
    b.p - a.p ||
    b._rawScore - a._rawScore ||
    (a.asset.bytes ?? 0) - (b.asset.bytes ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  const total = candidates.length;
  const sliced = candidates.slice(0, limit).map(({ _exact, _rawScore, ...rest }) => rest);
  const bestP = sliced[0]?.p ?? 0;
  const weak = sliced.length === 0 || bestP < WEAK_P;

  return {
    query: parsed.raw,
    parsed,
    filters,
    matches: sliced,
    bestP,
    weak,
    total,
  };
}

/**
 * Rank catalog assets in-memory for a natural-language query.
 * @param {object[]} assets
 * @param {string} query
 * @param {object} [opts]
 */
export function rank(assets, query, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 10;
  const parsed = parseQuery(query, opts);
  const filters = resolveEffectiveFilters(parsed.filters, opts);
  const candidates = [];

  for (const asset of assets ?? []) {
    if (!passesHardFilters(asset, filters, opts)) continue;
    const weights = assetTokenWeights(asset);
    const weightLookup = (token) => weights.get(token) ?? 0;
    const prefixLookup = (prefix) => {
      let best = 0;
      for (const [k, w] of weights.entries()) {
        if (!k.startsWith('=') && k.startsWith(prefix) && w > best) best = w;
      }
      return best;
    };
    const hit = scoreCandidate(asset, parsed, filters, weightLookup, prefixLookup);
    if (hit) candidates.push(hit);
  }

  return sortAndFinalize(candidates, parsed, filters, limit);
}

/**
 * Query a split k/v1/ index through `store.get(relPath) -> Promise<any> | any`.
 * Fetches ONLY the matching FNV-1a token buckets and needed asset pages.
 * @param {string} query
 * @param {{ get: (relPath: string) => any, manifest?: object }} store
 * @param {object} [opts]
 */
export async function findIndexed(query, store, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 10;
  const parsed = parseQuery(query, opts);
  const filters = resolveEffectiveFilters(parsed.filters, opts);

  const manifest = store.manifest ?? (await store.get('manifest.json'));
  if (!manifest || manifest.format !== FIND_FORMAT) {
    throw new Error(`Unsupported or missing k/v1 manifest (expected format ${FIND_FORMAT})`);
  }

  const buckets = manifest.buckets ?? DEFAULT_BUCKETS;
  const pageSize = manifest.pageSize ?? DEFAULT_PAGE_SIZE;
  const tFiles = manifest.files?.t ?? {};
  const aFiles = manifest.files?.a ?? {};

  // Collect all tokens needed from the split index
  const lookupTokens = new Set();
  if (parsed.phrase) lookupTokens.add(`=${parsed.phrase}`);
  for (const term of parsed.terms) {
    lookupTokens.add(term.canonical);
    for (const exp of term.expansions) lookupTokens.add(exp);
  }
  if (filters.style) {
    lookupTokens.add(filters.style);
    if (filters.style === 'low-poly') {
      lookupTokens.add('low');
      lookupTokens.add('poly');
    }
  }
  if (filters.color) {
    for (const c of COLOR_WORDS[filters.color] ?? [filters.color]) lookupTokens.add(c);
  }
  if (filters.element) {
    for (const e of ELEMENT_WORDS[filters.element] ?? [filters.element]) lookupTokens.add(e);
  }

  // Filter tokens for pure-filter queries (no subject terms)
  const filterTokens = [];
  if (parsed.terms.length === 0) {
    if (filters.genre) filterTokens.push(foldAscii(filters.genre));
    if (filters.type) filterTokens.push(foldAscii(filters.type));
    if (filters.format) filterTokens.push(foldAscii(filters.format));
    if (filters.transparent) filterTokens.push('transparent');
    if (filters.loop) filterTokens.push('loop');
    if (filters.animated) filterTokens.push('animated');
    for (const ft of filterTokens) lookupTokens.add(ft);
  }

  // Fetch only the FNV-1a buckets that correspond to lookupTokens
  const neededBuckets = new Set();
  for (const tok of lookupTokens) {
    const b = String(bucketOf(tok, buckets));
    if (tFiles[b]) neededBuckets.add(b);
  }

  const bucketEntries = await Promise.all(
    [...neededBuckets].map(async (b) => [b, await store.get(tFiles[b])])
  );
  const loadedBuckets = new Map(bucketEntries);

  // Build per-asset token->weight map for candidate indices
  const candidateWeights = new Map();
  const postingFor = (tok) => {
    const b = String(bucketOf(tok, buckets));
    const data = loadedBuckets.get(b);
    return data && Object.hasOwn(data, tok) ? data[tok] : null;
  };

  const recordTokenPostings = (tok) => {
    const pairs = postingFor(tok);
    if (!Array.isArray(pairs)) return false;
    for (let i = 0; i < pairs.length; i += 2) {
      const idx = pairs[i];
      const w = pairs[i + 1];
      let m = candidateWeights.get(idx);
      if (!m) {
        m = new Map();
        candidateWeights.set(idx, m);
      }
      const prev = m.get(tok) ?? 0;
      if (w > prev) m.set(tok, w);
    }
    return pairs.length > 0;
  };

  let candidateIndices;

  if (parsed.terms.length > 0) {
    // Union of assets matching any subject term (or exact phrase)
    if (parsed.phrase) recordTokenPostings(`=${parsed.phrase}`);
    for (const term of parsed.terms) {
      recordTokenPostings(term.canonical);
      for (const exp of term.expansions) recordTokenPostings(exp);
    }
    // Also check prefix matches inside already-loaded buckets if any subject token had 0 exact postings
    for (const term of parsed.terms) {
      if (!postingFor(term.canonical) && term.canonical.length >= 2 && !HAS_NON_ASCII.test(term.canonical)) {
        for (const data of loadedBuckets.values()) {
          if (!data) continue;
          for (const [k, pairs] of Object.entries(data)) {
            if (!k.startsWith('=') && k.startsWith(term.canonical) && Array.isArray(pairs)) {
              for (let i = 0; i < pairs.length; i += 2) {
                const idx = pairs[i];
                const w = pairs[i + 1] * 0.6;
                let m = candidateWeights.get(idx);
                if (!m) {
                  m = new Map();
                  candidateWeights.set(idx, m);
                }
                const prev = m.get(term.canonical) ?? 0;
                if (w > prev) m.set(term.canonical, w);
              }
            }
          }
        }
      }
    }
    candidateIndices = new Set(candidateWeights.keys());

    // Attach soft modifier weights ONLY for already-discovered candidates
    const softTokens = [];
    if (filters.style) {
      softTokens.push(filters.style, ...(filters.style === 'low-poly' ? ['low', 'poly'] : []));
    }
    if (filters.color) softTokens.push(...(COLOR_WORDS[filters.color] ?? [filters.color]));
    if (filters.element) softTokens.push(...(ELEMENT_WORDS[filters.element] ?? [filters.element]));
    for (const st of softTokens) {
      const pairs = postingFor(st);
      if (!Array.isArray(pairs)) continue;
      for (let i = 0; i < pairs.length; i += 2) {
        const idx = pairs[i];
        if (!candidateIndices.has(idx)) continue;
        const m = candidateWeights.get(idx);
        const prev = m.get(st) ?? 0;
        if (pairs[i + 1] > prev) m.set(st, pairs[i + 1]);
      }
    }
  } else if (filterTokens.length > 0) {
    // Intersect posting lists for pure filter queries
    let intersection = null;
    for (const ft of filterTokens) {
      const pairs = postingFor(ft);
      const set = new Set();
      if (Array.isArray(pairs)) {
        for (let i = 0; i < pairs.length; i += 2) set.add(pairs[i]);
      }
      if (intersection === null) {
        intersection = set;
      } else {
        for (const idx of intersection) {
          if (!set.has(idx)) intersection.delete(idx);
        }
      }
    }
    candidateIndices = intersection ?? new Set();
    for (const idx of candidateIndices) candidateWeights.set(idx, new Map());
    // Attach soft modifier weights
    const softTokens = [];
    if (filters.style) softTokens.push(filters.style);
    if (filters.color) softTokens.push(...(COLOR_WORDS[filters.color] ?? [filters.color]));
    if (filters.element) softTokens.push(...(ELEMENT_WORDS[filters.element] ?? [filters.element]));
    for (const st of softTokens) {
      const pairs = postingFor(st);
      if (!Array.isArray(pairs)) continue;
      for (let i = 0; i < pairs.length; i += 2) {
        const idx = pairs[i];
        if (!candidateIndices.has(idx)) continue;
        const m = candidateWeights.get(idx);
        const prev = m.get(st) ?? 0;
        if (pairs[i + 1] > prev) m.set(st, pairs[i + 1]);
      }
    }
  } else if (!parsed.raw) {
    // Empty browse query: fetch first page(s) up to limit
    candidateIndices = new Set();
    const maxBrowse = Math.min(manifest.count ?? 0, Math.max(limit, pageSize));
    for (let i = 0; i < maxBrowse; i++) {
      candidateIndices.add(i);
      candidateWeights.set(i, new Map());
    }
  } else {
    candidateIndices = new Set();
  }

  if (candidateIndices.size === 0) {
    return sortAndFinalize([], parsed, filters, limit);
  }

  // Fetch only the required asset pages in parallel
  const neededPages = new Set();
  for (const idx of candidateIndices) {
    const p = String(Math.floor(idx / pageSize));
    if (aFiles[p]) neededPages.add(p);
  }
  const pageEntries = await Promise.all(
    [...neededPages].map(async (p) => [Number(p), await store.get(aFiles[p])])
  );
  const loadedPages = new Map(pageEntries);

  const candidates = [];
  for (const idx of candidateIndices) {
    const pageNum = Math.floor(idx / pageSize);
    const offset = idx % pageSize;
    const rows = loadedPages.get(pageNum);
    if (!Array.isArray(rows) || !rows[offset]) continue;
    const asset = unpackAssetRow(rows[offset]);
    if (!passesHardFilters(asset, filters, opts)) continue;

    const wMap = candidateWeights.get(idx) ?? new Map();
    const weightLookup = (tok) => wMap.get(tok) ?? 0;
    const hit = scoreCandidate(asset, parsed, filters, weightLookup, null);
    if (hit) candidates.push(hit);
  }

  return sortAndFinalize(candidates, parsed, filters, limit);
}
