// SPDX-License-Identifier: MIT
/**
 * The rules that turn raw catalogue entries into names, descriptions, tags, groups and categories people can use.
 * Pure functions over plain objects: tools/enrich.mjs and `node tools/catalog.mjs split` both call enrichCatalog().
 *
 * A field that is already good is never changed, so running the rules twice changes nothing, and text that was
 * improved by hand survives. Hand decisions for whole packs live in tools/enrich/packs.json and always apply.
 */
import { loadRules } from './data.mjs';

let cached;
const rules = () => (cached ??= compile(loadRules()));

/** Prepare the rule data once: regexes, sets and lookup tables. */
export function compile(raw) {
  const { words, parts, packRules, taxonomy, packs } = raw;
  const partWords = new Map();
  const addParts = (list, kind) => list.forEach((w, i) => { if (!partWords.has(w)) partWords.set(w, { kind, rank: i }); });
  addParts(parts.maps, 'map');
  addParts(parts.expressions, 'expression');
  addParts(parts.stages, 'stage');
  addParts(parts.states, 'state');
  addParts(parts.actions, 'action');
  addParts(parts.directions, 'direction');
  addParts(parts.letters, 'letter');
  const styleOf = new Map();
  for (const [style, list] of Object.entries(words.styles)) for (const w of list) styleOf.set(w, style);
  const categories = new Map(taxonomy.categories.map(c => [c.slug, c]));
  return {
    raw, taxonomy, packs, categories,
    codePatterns: words.codePatterns.map(p => new RegExp(p, 'i')),
    codes: new Set(words.codes),
    expand: words.expand,
    keepUpper: new Map(words.keepUpper.map(w => [w.toLowerCase(), w])),
    colors: new Set(words.colors),
    filler: new Set(words.filler),
    shortWords: new Set(words.shortWords ?? []),
    brands: new Set(words.brands ?? []),
    notSubject: new Set(words.notSubject),
    styleOf,
    promptStyles: words.promptStyles ?? {},
    boilerplate: words.boilerplate.map(p => new RegExp(p, 'i')),
    partWords,
    numbered: new RegExp(parts.numbered, 'i'),
    mapNames: parts.mapNames,
    directionNames: parts.directionNames,
    packCategoryRules: packRules.categories.map(r => ({ ...r, re: r.match ? new RegExp(r.match, 'i') : null })),
    packSubRules: Object.fromEntries(Object.entries(packRules.subcategories)
      .map(([k, list]) => [k, list.map(r => ({ ...r, re: r.match ? new RegExp(r.match, 'i') : null }))])),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Words

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'with', 'on', 'in', 'to', 'by', 'from', 'at', 'is', 'its', 'vol', 'x', '&']);

export function slugify(text) {
  return String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const IRREGULAR = { wolves: 'wolf', knives: 'knife', leaves: 'leaf', elves: 'elf', shelves: 'shelf', halves: 'half',
  thieves: 'thief', calves: 'calf', scarves: 'scarf', staves: 'staff', dwarves: 'dwarf', lives: 'life', wives: 'wife',
  loaves: 'loaf', hooves: 'hoof', wolfs: 'wolf', mice: 'mouse', geese: 'goose', teeth: 'tooth', feet: 'foot', men: 'man',
  women: 'woman', children: 'child', people: 'person', dice: 'die', axes: 'axe', potatoes: 'potato', tomatoes: 'tomato',
  heroes: 'hero', volcanoes: 'volcano', cactuses: 'cactus', cacti: 'cactus', fungi: 'fungus', octopuses: 'octopus' };

export function singular(word) {
  const w = String(word);
  if (w.length <= 3 || /(ss|us|is|ics|ous)$/.test(w)) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses|zes)$/.test(w)) return w.slice(0, -2);
  if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w];
  if (/ves$/.test(w)) return w.slice(0, -1);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** True for a production code: w14, f01, s03, b106, abm, hme ... */
export function isCode(token, R = rules()) {
  const t = String(token).toLowerCase();
  return R.codes.has(t) || R.codePatterns.some(re => re.test(t));
}

/** Codes found in a piece of text (a name or a tag). */
export function codesIn(text, R = rules()) {
  return (String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(t => isCode(t, R));
}

function caseWord(word, first, R) {
  const lower = word.toLowerCase();
  if (R.keepUpper.has(lower)) return R.keepUpper.get(lower);
  if (/^d(4|6|8|10|12|20)$/.test(lower)) return lower.toUpperCase();
  if (/^(ww[12]|l\d|t\d|mk\d)$/.test(lower)) return lower.toUpperCase();
  return first ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
}

/** Sentence case for words made from a file name; proper nouns given in `keep` keep their case. */
export function sentence(words, R = rules(), keep = new Map()) {
  return words.filter(Boolean).map((w, i) => keep.get(w.toLowerCase()) ?? caseWord(w, i === 0, R)).join(' ')
    .replace(/\s+/g, ' ').trim();
}

/** Replace short forms and drop codes. */
function expandTokens(tokens, R, topic = []) {
  const out = [];
  for (const t of tokens) {
    const lower = t.toLowerCase();
    if (Object.hasOwn(R.expand, lower)) {
      const e = R.expand[lower];
      if (e) out.push(...e.split(' '));
      continue;
    }
    if (isCode(lower, R)) continue;
    // A short form of a word from the sheet topic: htr -> heater (Heater Shields), mim -> mimic (Mimics).
    if (lower.length <= 4 && !/\d/.test(lower) && topic.length) {
      const hit = topic.find(w => w.length > lower.length && w[0] === lower[0] && subsequence(lower, w));
      if (hit) { out.push(singular(hit)); continue; }
    }
    out.push(t);
  }
  return out;
}

function subsequence(short, long) {
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
}

// ---------------------------------------------------------------------------------------------------------------
// Packs

function packText(pack) {
  return `${pack.id} ${pack.name ?? ''} ${pack.description ?? ''}`.toLowerCase();
}

/** The category and subcategory a pack belongs to by the rules (ignores what the pack says). */
export function classifyPack(pack, R = rules()) {
  const text = packText(pack), idName = `${pack.id} ${pack.name ?? ''}`.toLowerCase();
  const over = R.packs[pack.id] ?? {};
  let category = over.category, subcategory = over.subcategory;
  if (!category) {
    const rule = R.packCategoryRules.find(r => (!r.type || r.type === pack.type) && (!r.re || r.re.test(idName)));
    category = rule?.category ?? 'props';
    subcategory = subcategory ?? rule?.subcategory;
  }
  if (!subcategory) {
    const list = R.packSubRules[category] ?? [];
    subcategory = (list.find(r => r.re && r.re.test(idName)) ?? list.find(r => !r.re))?.subcategory;
  }
  return { category, subcategory };
}

export function validHome(category, subcategory, R = rules()) {
  const c = R.categories.get(category);
  return Boolean(c && c.subcategories.some(s => s.slug === subcategory));
}

const MISSING_SPACE_EXT_RE = /(?<![/:\\_\w])([a-z0-9-]+)\.(cube|png|glb|wav|mp3|ogg|webp|jpg|hdr)\b/gi;
const BROKEN_HDR_ARTIFACT_RE = /\(\.high-dynamic-range\)|\s-degree\b/i;
const LUT_STUTTER_RE = /\b3D\s+LUT\s+3D\s+color-grading\s+LUTs\b/gi;
const COLOR_GRADE_STUTTER_RE = /\b(color[- ]grading)\s+color[- ]grades?\b/gi;
const COLOR_GRADE_DUP_RE = /\b(color[- ]grades?)\s+color[- ]grades?\b/gi;
const COLOR_GRADING_DUP_RE = /\b(color[- ]grading)\s+color[- ]grading\b/gi;
const SFX_STUTTER_RE = /\b(?:SFX\s+sound\s+effects?|sound\s+effects?\s+SFX)\b/gi;
const CATEGORY_NOUN_STUTTER_RE = /\b(sound\s+effects?|3D\s+models?|music\s+tracks?|environment\s+lighting|color\s+grades?|LUTs?|textures?|sprites?|icons?|models?|backgrounds?|skyboxes?|portraits?|music|tracks?|tilesets?|materials?|effects?|VFX|UI|packs?|probes?|domes?)\s+\1\b/gi;
const ADJ_WORD_DUP_RE = /\b([a-z]{2,})\s+\1\b/gi;
const HYPHEN_WORD_DUP_RE = /\b([a-z]+)-([a-z]{3,})\s+\2\b/gi;
const STEM2_DUP_RE = /\b([a-z]{3,})[- ]+([a-z]{3,})\s+([a-z]{3,})[- ]+([a-z]{3,})\b/gi;
const ADJ_PAIR_RE = /\b([a-z]{3,})\s+([a-z]{3,})\b/gi;

const stemWord = w => String(w).toLowerCase().replace(/(ing|ed|es|s)$/, '');

/** Returns the first missing-space extension typo (e.g. "Studio-grade.cube", "Radiance.HDR") or null. */
export function findMissingSpaceExtension(text) {
  MISSING_SPACE_EXT_RE.lastIndex = 0;
  const m = MISSING_SPACE_EXT_RE.exec(String(text ?? ''));
  return m ? m[0] : null;
}

/** Insert a missing space before a file extension in prose (skips URLs, paths and underscored filename suffixes like _mask16.png). */
export function cleanExtensionSpacing(text) {
  return String(text ?? '').replace(MISSING_SPACE_EXT_RE, '$1 .$2');
}

/** Returns the first repetitive/stuttering phrase or broken HDR artifact found in a title/description, or null. */
export function findRepetitiveText(text, { isTitle = false } = {}) {
  const s = String(text ?? '');
  if (!s) return null;
  for (const re of [LUT_STUTTER_RE, COLOR_GRADE_STUTTER_RE, COLOR_GRADE_DUP_RE, COLOR_GRADING_DUP_RE, SFX_STUTTER_RE, CATEGORY_NOUN_STUTTER_RE, ADJ_WORD_DUP_RE]) {
    re.lastIndex = 0;
    const m = re.exec(s);
    if (m) return m[0];
  }
  if (isTitle) {
    HYPHEN_WORD_DUP_RE.lastIndex = 0;
    const hm = HYPHEN_WORD_DUP_RE.exec(s);
    if (hm) return hm[0];
    ADJ_PAIR_RE.lastIndex = 0;
    let pm;
    while ((pm = ADJ_PAIR_RE.exec(s)) !== null) {
      const a = pm[1].toLowerCase(), b = pm[2].toLowerCase();
      if (singular(a) === singular(b)) return pm[0];
    }
  }
  STEM2_DUP_RE.lastIndex = 0;
  let sm;
  while ((sm = STEM2_DUP_RE.exec(s)) !== null) {
    if (stemWord(sm[1]) === stemWord(sm[3]) && stemWord(sm[2]) === stemWord(sm[4])) return sm[0];
  }
  if (BROKEN_HDR_ARTIFACT_RE.test(s)) return s.match(BROKEN_HDR_ARTIFACT_RE)[0];
  return null;
}

function isTitleCase(text) {
  const words = String(text ?? '').split(/\s+/).filter(w => /^[A-Za-z]{3,}/.test(w));
  if (words.length < 3) return false;
  const caps = words.slice(1).filter(w => /^[A-Z]/.test(w)).length;
  return caps >= 2;
}

function collapseStutters(text, { isTitle = false } = {}) {
  let out = String(text ?? '')
    .replace(/\(\.high-dynamic-range\)/gi, '(.hdr)')
    .replace(/(\(\.hdr\))\s+-degree\b/gi, '$1 360-degree')
    .replace(LUT_STUTTER_RE, '3D color-grading LUTs')
    .replace(COLOR_GRADE_STUTTER_RE, (_, g) => `${g} LUTs`)
    .replace(COLOR_GRADE_DUP_RE, '$1')
    .replace(COLOR_GRADING_DUP_RE, '$1')
    .replace(SFX_STUTTER_RE, m => (/^SFX\s+Sound|^Sound/.test(m) ? 'Sound Effects' : 'sound effects'));
  // Run category-noun & adjacent duplicate collapses until fixed point.
  for (let i = 0; i < 3; i++) {
    const prev = out;
    out = out
      .replace(CATEGORY_NOUN_STUTTER_RE, '$1')
      .replace(ADJ_WORD_DUP_RE, '$1');
    if (isTitle) {
      out = out
        .replace(HYPHEN_WORD_DUP_RE, '$1-$2')
        .replace(ADJ_PAIR_RE, (m, a, b) => (singular(a.toLowerCase()) === singular(b.toLowerCase()) ? b : m));
    }
    if (out === prev) break;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Clean missing-space extensions, repetitive stutters and casing anomalies in a pack title. */
export function cleanPackTitle(title) {
  let t = collapseStutters(cleanExtensionSpacing(title), { isTitle: true });
  if (isTitleCase(t)) {
    t = t.replace(/\benvironment lighting\b/g, 'Environment Lighting');
  }
  return t;
}

/** Clean missing-space extensions, repetitive stutters and broken HDR artifacts in a pack description. */
export function cleanPackDescription(description) {
  return collapseStutters(cleanExtensionSpacing(description), { isTitle: false });
}

/** Clean missing-space extensions and known LUT phrase stutters in an asset description without touching legitimate species/proper names. */
function cleanAssetDescription(description) {
  return cleanExtensionSpacing(description)
    .replace(LUT_STUTTER_RE, '3D color-grading LUTs')
    .replace(COLOR_GRADE_STUTTER_RE, (_, g) => `${g} LUTs`)
    .replace(COLOR_GRADE_DUP_RE, '$1')
    .replace(COLOR_GRADING_DUP_RE, '$1')
    .replace(/\s+/g, ' ').trim();
}

export function packTitle(pack, R = rules()) {
  const over = R.packs[pack.id]?.title;
  if (over) return over;
  let t = String(pack.name ?? pack.id)
    .replace(/\s*\(Vol\.\s*(\d+)\)/i, ', vol. $1')
    .replace(/\s+4K\/8K\b/i, '')
    .replace(/\s+/g, ' ').trim();
  t = t.replace(/^(\w)/, c => c.toUpperCase());
  return cleanPackTitle(t);
}

const PLURAL_TYPE = { sprite: 'sprites', icon: 'icons', model: '3D models', background: 'backgrounds', portrait: 'portraits',
  texture: 'textures', ui: 'UI images', music: 'music tracks', sound: 'sound effects' };

function mode(values) {
  const n = new Map();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
}

const FACTS = /\s*Contains \d[\d,]* .*$/;

/** One factual sentence about the files of a pack: count, format, size, transparency, groups. */
export function packFacts(pack, assets) {
  const n = assets.length;
  const cubeCount = assets.filter(a => a.format === 'cube').length;
  if (cubeCount > 0) {
    const pngCount = assets.filter(a => a.format === 'png').length;
    const otherCount = n - cubeCount - pngCount;
    const parts = [`${cubeCount.toLocaleString('en-US')} .cube 3D ${cubeCount === 1 ? 'LUT' : 'LUTs'}`];
    if (pngCount > 0) parts.push(`${pngCount.toLocaleString('en-US')} PNG reference ${pngCount === 1 ? 'strip' : 'strips'}`);
    if (otherCount > 0) parts.push(`${otherCount.toLocaleString('en-US')} other ${otherCount === 1 ? 'file' : 'files'}`);
    const bits = [`Contains ${parts.join(' and ')}`];
    const size = mode(assets.filter(a => a.width).map(a => `${a.width}×${a.height}`));
    if (size) bits.push(`mostly ${size}`);
    const groups = new Set(assets.map(a => a.group).filter(Boolean)).size;
    if (groups) bits.push(`in ${groups} paired ${groups === 1 ? 'set' : 'sets'}`);
    return bits.join(', ') + '.';
  }
  const hdrCount = assets.filter(a => a.format === 'hdr').length;
  if (hdrCount > 0) {
    const pngCount = assets.filter(a => a.format === 'png').length;
    const otherCount = n - hdrCount - pngCount;
    const parts = [`${hdrCount.toLocaleString('en-US')} .hdr IBL environment ${hdrCount === 1 ? 'map' : 'maps'}`];
    if (pngCount > 0) parts.push(`${pngCount.toLocaleString('en-US')} PNG preview ${pngCount === 1 ? 'image' : 'images'}`);
    if (otherCount > 0) parts.push(`${otherCount.toLocaleString('en-US')} other ${otherCount === 1 ? 'file' : 'files'}`);
    const bits = [`Contains ${parts.join(' and ')}`];
    const size = mode(assets.filter(a => a.width).map(a => `${a.width}×${a.height}`));
    if (size) bits.push(`mostly ${size}`);
    const groups = new Set(assets.map(a => a.group).filter(Boolean)).size;
    if (groups) bits.push(`in ${groups} paired ${groups === 1 ? 'set' : 'sets'}`);
    return bits.join(', ') + '.';
  }
  const formats = [...new Set(assets.map(a => a.format.toUpperCase()))].join('/');
  const bits = [`Contains ${n.toLocaleString('en-US')} ${formats} ${n === 1 ? (PLURAL_TYPE[pack.type] ?? 'files').replace(/s$/, '') : PLURAL_TYPE[pack.type] ?? 'files'}`];
  const size = mode(assets.filter(a => a.width).map(a => `${a.width}×${a.height}`));
  if (size) bits.push(`mostly ${size}`);
  if (assets.length && assets.every(a => a.alpha === true)) bits.push('with transparent backgrounds');
  const secs = assets.map(a => a.seconds).filter(s => typeof s === 'number');
  if (secs.length) bits.push(`${Math.min(...secs).toFixed(1)} to ${Math.max(...secs).toFixed(1)} seconds long`);
  const tris = assets.map(a => a.triangles).filter(s => typeof s === 'number');
  if (tris.length) bits.push(`${Math.min(...tris).toLocaleString('en-US')} to ${Math.max(...tris).toLocaleString('en-US')} triangles`);
  const groups = new Set(assets.map(a => a.group).filter(Boolean)).size;
  if (groups) bits.push(`in ${groups} ${groups === 1 ? 'set' : 'sets'} of frames, views or maps`);
  return bits.join(', ') + '.';
}

const KW_STOP = new Set(['across', 'map', 'maps', 'class', 'sets', 'collection', 'sheets', 'covering', 'spanning', 'various',
  'assorted', 'mixed', 'plus', 'more', 'extra', 'edition', 'occlusion', 'ambient', 'native', 'distinct', 'each', 'every', 'new']);

function packKeywords(pack, assets, home, style, R) {
  const counts = new Map();
  for (const a of assets) for (const t of a.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  const words = [];
  const add = w => {
    const k = String(w).toLowerCase().trim();
    if (!k || k.length < 3 || STOP.has(k) || KW_STOP.has(k) || R.filler.has(k) || isCode(k, R) || /^\d+$/.test(k) || words.includes(k)) return;
    words.push(k);
  };
  const sub = R.categories.get(home.category)?.subcategories.find(s => s.slug === home.subcategory);
  for (const w of packTitle(pack, R).toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? []) add(singular(w));
  for (const w of sub?.keywords ?? []) if (words.length < 10) add(w);
  if (style) add(style);
  for (const [t] of [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) { if (words.length >= 20) break; add(t); }
  for (const w of R.categories.get(home.category)?.keywords ?? []) if (words.length < 8) add(w);
  return words.slice(0, 20);
}

function packStyle(pack, R) {
  const tokens = `${pack.id} ${pack.name} ${pack.description}`.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  const counts = new Map();
  for (const t of tokens) { const s = R.styleOf.get(t); if (s) counts.set(s, (counts.get(s) ?? 0) + 1); }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// ---------------------------------------------------------------------------------------------------------------
// Assets: tokens, groups and parts

function itemTokens(asset) {
  return asset.id.split('/')[1].split('-').filter(Boolean);
}

/** Leading production codes: "w20-abm-..." -> drop "w20" and "abm"; "s03" sheet numbers are returned apart. */
function stripLead(tokens, R) {
  let t = tokens.slice(), sheet;
  if (/^w\d+$/.test(t[0]) && t.length > 2) t = t.slice(2);
  if (/^b\d{3}$/.test(t[0]) && t.length > 1) t = t.slice(1);
  if (/^s\d{2}$/.test(t[0]) && t.length > 1) { sheet = t[0]; t = t.slice(1); }
  return { tokens: t, sheet };
}

const PART_NOUN = /^(frame|frames|layer|stage|tier|phase|variant|var|step|pose|cycle)$/i;

function partInfo(token, R) {
  const t = token.toLowerCase();
  if (R.numbered.test(t)) return { kind: 'number', rank: 0 };
  return R.partWords.get(t) ?? null;
}

/**
 * Split item tokens into the group key and the part: a frame number (f01), a parallax layer (l0) or trailing
 * part words (idle, walk, e, normal, broken, angry, ...).
 */
export function splitPart(tokens, R = rules()) {
  const frame = tokens.findIndex((t, i) => i > 0 && /^f\d{1,3}$/i.test(t));
  if (frame > 0) return { key: tokens.slice(0, frame), part: tokens.slice(frame) };
  const layer = tokens.findIndex((t, i) => i > 0 && /^l\d$/i.test(t));
  if (layer > 0) return { key: tokens.slice(0, layer), part: tokens.slice(layer) };
  let end = tokens.length;
  while (end > 1 && partInfo(tokens[end - 1], R)) end--;
  // A trailing number alone is a variant only when something precedes it.
  return { key: tokens.slice(0, end), part: tokens.slice(end) };
}

function partOrder(part, R) {
  let order = 0;
  for (const t of part) {
    const m = /\d+/.exec(t);
    if (m && R.numbered.test(t)) return Number(m[0]);
  }
  const first = part.map(t => partInfo(t, R)).find(Boolean);
  if (first) order = first.rank + 1;
  return order;
}

function partLabel(part, R) {
  const out = [];
  for (const raw of part) {
    const t = raw.toLowerCase();
    let m;
    if ((m = /^f(\d+)$/.exec(t))) out.push(`frame ${Number(m[1])}`);
    else if ((m = /^l(\d)$/.exec(t))) out.push(`layer ${m[1]}`);
    else if ((m = /^(s|stage)(\d)$/.exec(t))) out.push(`stage ${m[2]}`);
    else if ((m = /^(t|tier)(\d)$/.exec(t))) out.push(`tier ${m[2]}`);
    else if ((m = /^(p|phase)(\d)$/.exec(t))) out.push(`phase ${m[2]}`);
    else if ((m = /^(v|var|variant)(\d+)$/.exec(t))) out.push(`variant ${Number(m[2])}`);
    else if (/^\d+$/.test(t)) out.push(String(Number(t)));
    else if (Object.hasOwn(R.mapNames, t) && part.length === 1) out.push(R.mapNames[t]);
    else if (Object.hasOwn(R.directionNames, t) && partInfo(t, R)?.kind === 'direction' && part.length > 1) out.push(`facing ${R.directionNames[t]}`);
    else if (t === 'dir') continue;
    else if (R.raw.parts.letters.includes(t)) out.push(t.toUpperCase());
    else if (Object.hasOwn(R.expand, t)) { if (R.expand[t]) out.push(R.expand[t]); }
    else out.push(t);
  }
  return out.join(' ').replace(/\bfacing (\w+(-\w+)?) facing\b/, 'facing $1').trim();
}

/** The common leading words of several names, ignoring case. */
function commonPrefix(names) {
  const split = names.map(n => n.split(/\s+/));
  const first = split[0];
  let i = 0;
  while (i < first.length && split.every(s => s[i] && s[i].toLowerCase() === first[i].toLowerCase())) i++;
  return first.slice(0, i).join(' ');
}

// ---------------------------------------------------------------------------------------------------------------
// Text checks

export function boilerplate(description, R = rules()) {
  const d = String(description ?? '').trim();
  return !d || R.boilerplate.some(re => re.test(d));
}

export function badName(name, R = rules()) {
  const n = String(name ?? '').trim();
  if (!n) return true;
  if (codesIn(n, R).length) return true;
  return /_/.test(n);
}

export function badTag(tag, R = rules()) {
  const t = String(tag).toLowerCase();
  return !t || isCode(t, R) || t.split('-').some(w => R.brands.has(w)) || /^\d+$/.test(t) || (/^[b-df-hj-np-tv-xz]{2,4}$/.test(t) && !R.shortWords.has(t)) || t.length < 2 || t !== String(tag) || codesIn(t, R).length > 0;
}

// ---------------------------------------------------------------------------------------------------------------
// One pack

function styleFor(asset, tokens, pack, packDefault, R, promptText) {
  // The old tags count only on the first run: later runs see tags this file wrote itself.
  const fields = [...tokens.map(t => t.toLowerCase()), ...(pack.slug ? [] : (asset.tags ?? []).map(t => t.toLowerCase()))];
  for (const f of fields.slice(0, tokens.length)) { const s = R.styleOf.get(f); if (s) return s; }
  // Then the words of the generation prompt, which do not change between runs.
  const text = ` ${String(promptText ?? '').toLowerCase()} `;
  if (text.trim()) {
    let best;
    for (const [style, list] of Object.entries(R.promptStyles)) {
      const at = Math.min(...list.map(w => { const i = text.indexOf(w); return i < 0 ? Infinity : i; }));
      if (at < Infinity && (!best || at < best[1])) best = [style, at];
    }
    if (best) return best[0];
  }
  for (const f of fields.slice(tokens.length)) { const s = R.styleOf.get(f); if (s) return s; }
  return packDefault;
}

function cleanSentence(text) {
  let s = String(text)
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;:!?])|\s+\.(?![a-z0-9])/gi, (_, p) => p ?? '.')
    .trim()
    .replace(/^[,;:\s-]+|[,;:\s]+$/g, '');
  if (!s) return '';
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (!/[.!?…]$/.test(s)) s += '.';
  return s;
}

// Prompt clauses about rendering, lighting, framing or format, not about the thing in the picture.
const STYLE_CLAUSE = /\b(render(ed)?|lighting|outline[sd]?|palette|anti-alias\w*|pixel grid|integer pixel|shading|blur|gradients?|readability|srgb|midtones|occlusion|seamless|edge-to-edge|wrap|game[- ]asset|game art|illustration|brush-?strokes?|silhouette|studio|calibrated|\d{4}k|softbox|photoreal\w*|physically|dielectric|micro-detail|orthographic|uniform scale|cast shadows?|transparent|centered|aaa|high-resolution|ultra-detailed|masterwork|cel-shaded|flat colou?rs?|line ?art|bold lines|aesthetic|resolution|[48]k\b|16:9|composition|camera|framing|cinematic|no (text|ui|borders?|characters?|ground|buildings|letters|watermarks?|logos?)|zero |without |purely pictorial|aged rust|linework|line art|cel shading|highlights?|tones?|strokes?|desaturated|contrast|key light|negative space|texture|accents|ink wash|edges|patina|grime|depth|\d+px|#[0-9a-f]{6}|key-art|art style|look|finish|lineart|indexed|dithering|vignette|bokeh|(2d|3d) (game|playable)\b[^,]*\b(sprite|icon|portrait|prop|backdrop)s?)\b/i;

/** The prompt without its style clauses: "Crisp 16-bit pixel art ..., 1px outline, ..., goggled kid with a jetpack" -> the kid. */
export function promptContent(text) {
  let t = String(text ?? '').replace(/\s+/g, ' ').trim();
  // "Style words ...: subject" -> subject.
  const colon = t.indexOf(': ');
  if (colon > 0 && colon < 400 && (STYLE_CLAUSE.test(t.slice(0, colon)) || /\b(sprite|icon|emblem|portrait|art|tile|swatch|ui)\b/i.test(t.slice(0, colon)))) t = t.slice(colon + 2);
  const clauses = t.split(/(?<=[,.;])\s+/);
  const kept = clauses.filter(c => !STYLE_CLAUSE.test(c));
  let out = kept.join(' ').replace(/[,;]\s*$/, '').trim();
  if (out.length < 20) out = t;
  // "Masterwork hand-painted RPG equipment icon of X" -> X.
  out = out.replace(/^[^,:.]{0,90}?\b(sprite|icon|illustration|art|render|asset|portrait|tile|swatch|emblem|badge)s? (of|showing|depicting) (an? |the )?/i, '');
  return out;
}

function promptDescription(text) {
  if (!text) return '';
  let s = promptContent(text)
    .replace(/^(isolated|consistent|crisp|clean|single|top-down 3\/4 rpg|side-view)[^:]{0,120}:\s*/i, '')
    .replace(/^(consistent|isolated|single)\s+/i, '')
    .replace(/^(consistent |isolated )?(side-view |top-down (3\/4 )?)?(2d )?(rpg |game |arpg )?(character )?(sprite|art|illustration|icon) of /i, '')
    .replace(/,?\s*(identical|consistent|exact same) (outfit|scale|proportions|costume|palette)[^,;.]*/gi, '')
    .replace(/\s*\((purely pictorial|zero letters)[^)]*\)/gi, '')
    .replace(/\s+/g, ' ').trim();
  if (s.length < 12) return '';
  if (s.length > 320) s = s.slice(0, 320).replace(/[,;]?\s+\S*$/, '') + '…';
  return cleanSentence(s);
}

function technical(asset, pack) {
  if (asset.format === 'glb') {
    const bits = [`GLB model`];
    if (asset.triangles) bits.push(`${asset.triangles.toLocaleString('en-US')} triangles`);
    if (asset.animations) bits.push(`${asset.animations} animation${asset.animations > 1 ? 's' : ''}`);
    return bits.join(', ');
  }
  if (typeof asset.seconds === 'number') {
    const ch = asset.channels === 1 ? 'mono' : asset.channels === 2 ? 'stereo' : '';
    return [`${asset.format.toUpperCase()}`, ch, `${asset.seconds.toFixed(2)} seconds`, asset.loop ? 'seamless loop' : ''].filter(Boolean).join(', ');
  }
  if (asset.width) return `${asset.width}×${asset.height} ${asset.format.toUpperCase()}${asset.alpha ? ' with transparency' : ''}`;
  return asset.format.toUpperCase();
}

const KIND = { sprite: 'sprite', icon: 'icon', model: '3D model', background: 'background', portrait: 'portrait', texture: 'texture',
  ui: 'UI image', music: 'music track', sound: 'sound effect' };

function metaDescription(asset, info, pack, title) {
  const kind = asset.format === 'cube' ? '3D LUT'
    : asset.format === 'hdr' ? 'HDRI environment map'
    : (KIND[pack.type] ?? 'file');
  let what;
  if (info.groupName && info.part) {
    const map = pack.type === 'texture' && /map$/.test(info.part);
    what = map ? `${cap(info.part)} of the ${info.groupName.toLowerCase()} material` : `${cap(info.part)} of ${info.groupName}`;
  } else what = info.name;
  const topic = info.topic ? ` from the ${info.topic} set` : '';
  return cleanSentence(`${what}, ${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}${topic} in “${title}”. ${technical(asset, pack)}`);
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Enrich one pack. `pack` and `assets` are the pack-file shapes (no defaults); returns new objects.
 * ctx: { prompts: Map, used: Set of pack slugs, R }
 */
export function enrichPack(pack, assets, ctx = {}) {
  const R = ctx.R ?? rules();
  const prompts = ctx.prompts ?? new Map();
  const over = R.packs[pack.id] ?? {};

  // Pack home and text.
  const home = validHome(pack.category, pack.subcategory, R) && !over.category ? { category: pack.category, subcategory: pack.subcategory } : classifyPack(pack, R);
  if (over.category) Object.assign(home, { category: over.category, subcategory: over.subcategory });
  const title = over.title ?? cleanPackTitle(pack.title && !codesIn(pack.title, R).length ? pack.title : packTitle(pack, R));
  const style = over.style ?? packStyle(pack, R);

  // Asset tokens.
  const rows = assets.map(a => {
    const { tokens, sheet } = stripLead(itemTokens(a), R);
    return { a, tokens, sheet };
  });
  // Sheet topics: the words every file of one sheet shares after its sheet number.
  const bySheet = Object.groupBy(rows.filter(r => r.sheet), r => r.sheet);
  for (const list of Object.values(bySheet)) {
    if (list.length < 3) continue;
    let n = 0;
    while (list.every(r => r.tokens[n] && r.tokens[n] === list[0].tokens[n] && r.tokens.length > n + 1)) n++;
    for (const r of list) { r.topic = r.tokens.slice(0, n); r.tokens = r.tokens.slice(n); }
  }
  // Groups: files whose names match once the part words are removed.
  for (const r of rows) {
    const { key, part } = splitPart(r.tokens, R);
    r.key = (r.sheet ? r.sheet + ':' : '') + key.join('-');
    r.keyTokens = key; r.part = part;
  }
  const byKey = Object.groupBy(rows, r => r.key);
  const groupSlugs = new Map(); // key -> slug
  for (const [key, list] of Object.entries(byKey)) {
    if (list.length < 2 || list.some(r => !r.part.length)) continue;
    if (new Set(list.map(r => r.part.join('-'))).size < list.length) continue;
    const base = slugify(expandTokens(list[0].keyTokens, R, list[0].topic).join('-')) || slugify(list[0].keyTokens.join('-'));
    let slug = base, n = 2;
    while ([...groupSlugs.values()].includes(slug)) slug = `${base}-${n++}`;
    groupSlugs.set(key, slug);
  }
  // Names of groups: the shared start of the members' names when those are clean, else the cleaned file name.
  const groupNames = new Map();
  for (const [key, slug] of groupSlugs) {
    const list = byKey[key];
    const existing = list.find(r => r.a.groupName)?.a.groupName;
    if (existing) { groupNames.set(key, existing); continue; }
    const names = list.map(r => r.a.name);
    const fromFile = sentence(nameWords(list[0].keyTokens, list[0].topic, R), R);
    let gname = '';
    if (names.every(n => !badName(n, R))) {
      gname = commonPrefix(names.map(n => n.replace(/,.*$/, ''))).replace(/[\s,:;—–-]+$/, '');
      const words = gname.split(/\s+/);
      while (words.length > 1 && (PART_NOUN.test(words[words.length - 1]) || /^\d+$/.test(words[words.length - 1]))) words.pop();
      gname = words.join(' ').replace(/[\s,:;—–-]+$/, '');
      // A name that only repeats the file name ("Blackmage Walk Down") reads better rebuilt from the words.
      const plain = w => expandTokens(slugify(w).split('-').filter(Boolean), R, list[0].topic ?? []).join('-').toLowerCase();
      if (gname.length < 3 || plain(gname) === plain(list[0].keyTokens.join(' '))) gname = '';
    }
    if (!gname) gname = fromFile;
    groupNames.set(key, gname || slug);
  }

  // Old tags put on nearly every file of a pack say something about the pack, not the file: they move to the
  // pack keywords unless the file's own name, description or prompt mentions them.
  const tagCount = new Map();
  for (const r of rows) for (const t of new Set(r.a.tags ?? [])) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  // Done once, on the first run (before the pack has a slug), so later runs and hand-edited tags are left alone.
  const packWide = new Set(rows.length >= 8 && !pack.slug ? [...tagCount].filter(([, n]) => n >= rows.length * 0.9).map(([t]) => t) : []);

  const out = rows.map(r => {
    const a = { ...r.a };
    const promptInfo = a.localPath ? prompts.get(a.localPath) : undefined;
    const topic = r.topic?.length ? sentence(expandTokens(r.topic, R), R).toLowerCase() : '';
    const slug = groupSlugs.get(r.key);
    const info = { topic };
    if (a.group) {
      info.groupName = a.groupName; info.part = a.part;
    } else if (slug) {
      a.group = slug;
      a.groupName = groupNames.get(r.key);
      a.part = partLabel(r.part, R) || r.part.join(' ');
      a.order = partOrder(r.part, R);
      info.groupName = a.groupName; info.part = a.part;
      if (a.part && (badName(a.name, R) || !a.name.toLowerCase().startsWith(a.groupName.toLowerCase()) || onlyPart(a.name.slice(a.groupName.length), r.part, R))) {
        a.name = `${a.groupName}, ${a.part}`;
      }
    }
    const oldName = r.a.name;
    if (badName(a.name, R)) {
      const fromPrompt = promptInfo?.name && !badName(promptInfo.name, R) ? promptInfo.name : '';
      a.name = fromPrompt || withTopic(sentence(nameWords(r.tokens, r.topic, R), R), r.topic, R) || a.id.split('/')[1];
    }
    info.name = a.name;

    // Description.
    let d = String(a.description ?? '');
    if (oldName !== a.name && oldName && d.startsWith(oldName)) d = a.name + d.slice(oldName.length);
    if (boilerplate(d, R) || d.trim().toLowerCase() === a.name.toLowerCase() || (ctx.repeated?.has(d) && !a.group)) {
      d = promptDescription(promptInfo?.text);
      // A prompt cell alone ("Ignition spark onset frame 1.") does not say what the picture shows: lead with the name.
      if (d && a.group) d = cleanSentence(d.replace(/\s*\bframe \d+( of \d+)?\b:?/gi, ' '));
      if (d && (a.group || d.length < 90 || /^(facing|frame|stage|step|row|cell|pose)\b/i.test(d))) {
        const head = (a.groupName ?? a.name).toLowerCase().split(/\s+/).filter(w => w.length > 3 && !partInfo(w, R));
        if (a.group || !head.some(w => d.toLowerCase().includes(w))) d = cleanSentence(`${a.name}: ${d.charAt(0).toLowerCase()}${d.slice(1)}`);
      }
      d ||= metaDescription(a, info, pack, title);
    }
    // The same sentence on many files ("Toppling downward in defeat pose."): say which file this is.
    if (boilerplate(d, R)) d = metaDescription(a, info, pack, title);
    if (ctx.repeated?.has(d) && !d.toLowerCase().startsWith(a.name.toLowerCase())) d = cleanSentence(`${a.name}: ${d.charAt(0).toLowerCase()}${d.slice(1)}`);
    a.description = cleanAssetDescription(d);

    // Style and subject.
    if (!a.style) { const s = styleFor(a, itemTokens(a), pack, style, R, promptInfo?.text); if (s && !['music', 'sound'].includes(pack.type)) a.style = s; }
    if (a.subject && R.brands.has(a.subject)) delete a.subject;
    if (!a.subject && ['sprite', 'icon', 'portrait', 'model'].includes(pack.type)) {
      const core = (a.groupName ?? a.name).replace(/,.*$/, '').toLowerCase().match(/[a-z][a-z'-]+/g) ?? [];
      const last = core.reverse().find(w => !R.colors.has(w) && !R.notSubject.has(w) && !R.styleOf.has(w) && !R.brands.has(w) && !partInfo(w, R) && !STOP.has(w));
      if (last && last.length >= 3) a.subject = singular(last);
    }

    // Tags.
    const own = `${a.name} ${a.description} ${promptInfo?.text ?? ''} ${a.id.split('/')[1]}`.toLowerCase();
    if (!r.a.group) a.tags = (r.a.tags ?? []).filter(t => !packWide.has(t) || own.includes(String(t).toLowerCase()) || own.includes(singular(String(t).toLowerCase())));
    a.tags = cleanTags(a, r, pack, topic, R, home);
    // Invariant: enrichment never strips, clears, or overwrites existing preview URLs or measured modelFacts.
    if (r.a.preview !== undefined) a.preview = r.a.preview;
    if (r.a.modelFacts !== undefined) a.modelFacts = r.a.modelFacts;
    return a;
  });

  // Pack fields, after the assets so facts and keywords see the result.
  const p = { ...pack };
  p.title = title;
  p.name = title;
  if (!p.slug) {
    let base = over.slug ?? shortSlug(title), slug = base, n = 2;
    while (ctx.used?.has(slug) && ctx.used.get?.(slug) !== pack.id) slug = `${base}-${n++}`;
    p.slug = slug;
  }
  ctx.used?.set?.(p.slug, pack.id);
  p.category = home.category;
  p.subcategory = home.subcategory;
  if (over.keywords) p.keywords = over.keywords;
  else if (!Array.isArray(p.keywords) || p.keywords.length < 8 || p.keywords.some(k => badTag(k, R))) p.keywords = packKeywords(pack, out, home, style, R);
  else if (p.keywords.length > 20) {
    const trimmed = [...new Set(p.keywords)].slice(0, 20);
    p.keywords = trimmed.length >= 8 ? trimmed : packKeywords(pack, out, home, style, R);
  }
  let base = over.description ?? String(pack.description ?? '').replace(FACTS, '');
  if (boilerplate(base, R)) base = `${title}.`;
  base = cleanPackDescription(base);
  p.description = `${cleanSentence(base)} ${packFacts(pack, out)}`.trim();
  return { pack: orderPack(p), assets: out };
}

/** A slug of at most 48 characters, cut at a word. */
export function shortSlug(text, max = 48) {
  const s = slugify(text);
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1).replace(/-[^-]*$/, '');
  return cut.replace(/-(and|or|of|with|the|a|for)$/, '');
}

/** True when the rest of a name says no more than the raw part tokens ("Frame 01", "albedo", "Walk 2"). */
function onlyPart(rest, part, R) {
  const raw = new Set(part.flatMap(t => [t.toLowerCase(), String(Number(t.replace(/^\D+/, '')))]));
  const words = slugify(rest).split('-').filter(Boolean);
  return words.every(w => raw.has(w) || raw.has(String(Number(w))) || PART_NOUN.test(w) || isCode(w, R) || /^\d+$/.test(w) && raw.has(String(Number(w))));
}

/** "Crimson chevron" from the sheet "heater shields" -> "Crimson chevron heater shield". */
function withTopic(name, topic, R) {
  if (!name || !topic?.length) return name;
  const words = expandTokens(topic, R);
  const last = words[words.length - 1]?.toLowerCase();
  if (!last || !/[^s]s$/.test(last) || words.length > 3) return name;
  const noun = singular(last), have = name.toLowerCase().split(/\s+/).map(w => singular(w));
  if (have.includes(noun)) return name;
  return `${name} ${[...words.slice(0, -1), noun].join(' ').toLowerCase()}`;
}

function nameWords(tokens, topic, R) {
  let words = expandTokens(tokens, R, topic ?? []).filter(w => !/^\d+$/.test(w) || tokens.length === 1);
  // Colour variants read better first: "dragon heater crimson" -> "crimson dragon heater".
  if (words.length > 1 && R.colors.has(words[words.length - 1].toLowerCase())) words = [words[words.length - 1], ...words.slice(0, -1)];
  return words;
}

function cleanTags(a, r, pack, topic, R, home = {}) {
  const tags = [];
  // Words used only to reach four tags; skipped everywhere else so a second run gives the same list.
  const fallback = [...new Set([pack.type, ...(KIND[pack.type] ?? '').toLowerCase().split(' '), singular(home.subcategory ?? ''), singular(home.category ?? '')].filter(w => w && w.length > 1))];
  const add = raw => {
    for (const piece of String(raw).toLowerCase().split(/[\s,]+/)) {
      let t = piece.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
      if (Object.hasOwn(R.expand, t)) t = R.expand[t].toLowerCase();
      if (!t || t.length < 3 || STOP.has(t) || R.filler.has(t) || fallback.includes(t) || badTag(t, R) || t === String(pack.genre).toLowerCase() || tags.includes(t)) continue;
      if (t.includes(' ')) { for (const w of t.split(' ')) add(w); continue; }
      tags.push(t);
    }
  };
  if (a.subject) add(a.subject);
  for (const w of (a.groupName ?? a.name).toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? []) add(w.replace(/'s$/, ''));
  if (a.part) for (const w of a.part.split(/\s+/)) if (!/^\d+$/.test(w) && w.length > 2) add(w);
  for (const w of topic.split(/\s+/)) add(w);
  if (a.style) add(a.style);
  for (const t of a.tags ?? []) add(t);
  if (tags.length < 4) for (const w of (a.description ?? '').toLowerCase().match(/[a-z]{4,}/g) ?? []) { if (tags.length >= 4) break; add(w); }
  if (tags.length < 4) for (const k of fallback) if (!tags.includes(k)) tags.push(k);
  return tags.slice(0, 14);
}

const PACK_ORDER = ['id', 'slug', 'title', 'name', 'genre', 'category', 'subcategory', 'type', 'description', 'keywords', 'games', 'publicationStatus', 'metadataVersion'];
function orderPack(p) {
  const keys = [...PACK_ORDER.filter(k => p[k] !== undefined), ...Object.keys(p).filter(k => !PACK_ORDER.includes(k))];
  return Object.fromEntries(keys.map(k => [k, p[k]]));
}

/**
 * Enrich every pack. `packs` is a list of { pack, assets } in pack-file shape.
 * Descriptions repeated word for word by many different files count as boilerplate.
 */
export function enrichCatalog(packs, options = {}) {
  let list = enrichOnce(packs, options);
  for (let i = 0; i < 4; i++) {
    const { packs: next, dropped } = dropSections(list);
    if (!dropped) break;
    list = enrichOnce(next, options);
  }
  return list;
}

/**
 * Sheets are made in sections, and names came out as "Bionic arms Chrome Cyber Arm". The section says nothing about the
 * one item, and makes a search for "barrel" find every crate of "Barrels crates". A section is a plural phrase that at
 * least 5 items of a pack start with, followed by at least 4 different words.
 */
export function dropSections(packs) {
  let dropped = 0;
  const words = a => a.name.replace(/,.*$/, '').split(/\s+/);
  const lead = (x, k) => x.slice(0, k).join(' ').toLowerCase();
  const next = packs.map(({ pack, assets }) => {
    if (!['sprite', 'icon', 'ui'].includes(pack.type)) return { pack, assets };
    const seen = new Map();
    for (const a of assets) {
      const x = words(a);
      for (const k of [2, 3, 4]) if (x.length >= k + 2) {
        const e = seen.get(lead(x, k)) ?? { items: new Set(), after: new Set() };
        e.items.add(a.group ?? a.id);
        e.after.add(x[k].toLowerCase());
        seen.set(lead(x, k), e);
      }
    }
    const isSection = (x, k) => {
      const text = lead(x, k), e = seen.get(text);
      return /^[a-z' -]+$/.test(text) && /(?:[a-z]{2}[^aiuos\W]|[aeo])s$/.test(text.split(' ').find(w => /[^aius]s$/.test(w)) ?? '')
        && e.items.size >= 5 && e.after.size >= 4;
    };
    let changed = false;
    const list = assets.map(a => {
      const x = words(a), k = [4, 3, 2].find(n => x.length >= n + 2 && isSection(x, n));
      if (!k) return a;
      changed = true;
      dropped++;
      const head = x.slice(0, k).join(' '), rest = a.name.slice(head.length).trim();
      const name = rest[0].toUpperCase() + rest.slice(1);
      return { ...a, name, ...(a.description?.startsWith(a.name) ? { description: name + a.description.slice(a.name.length) } : {}) };
    });
    return changed ? { pack, assets: list } : { pack, assets };
  });
  return { packs: next, dropped };
}

function enrichOnce(packs, { prompts, R = rules() } = {}) {
  const run = repeated => {
    const used = new Map();
    for (const { pack } of packs) if (pack.slug) used.set(pack.slug, pack.id);
    return packs.map(({ pack, assets }) => enrichPack(pack, assets, { prompts, used, repeated, R }));
  };
  const repeated = repeatedDescriptions(packs.flatMap(p => p.assets));
  const first = run(repeated);
  // New descriptions taken from prompts can repeat too; a second pass marks them now rather than on the next run.
  const more = [...repeatedDescriptions(first.flatMap(p => p.assets))].filter(d => !repeated.has(d));
  if (!more.length) return first;
  return run(new Set([...repeated, ...more]));
}

/** Descriptions shared by 6 or more files that are not frames of one group. */
export function repeatedDescriptions(assets, limit = 6) {
  const seen = new Map();
  for (const a of assets) {
    const d = a.description;
    if (!d) continue;
    const key = a.group ? `${a.id.split('/')[0]}/${a.group}` : a.id;
    const s = seen.get(d) ?? new Set();
    s.add(key);
    seen.set(d, s);
  }
  return new Set([...seen].filter(([, s]) => s.size >= limit).map(([d]) => d));
}

export { rules as loadCompiledRules };
