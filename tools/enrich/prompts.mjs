// SPDX-License-Identifier: MIT
/**
 * Read generation manifests (the prompts that made the images) from a local folder that is not part of this
 * repository, and return what each prompt says about one output file. Only the derived text goes into the
 * catalogue: the prompts themselves are never committed.
 *
 *   const prompts = loadPrompts(dir)   // Map localPath -> { name, title, text, style }
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const norm = p => 'generated/' + String(p).replace(/\\/g, '/').replace(/^\.?\/?(generated\/)?/, '');

/** The cells of a sheet prompt: "Row 1: (1) red fox; (2) blue fox | Row 2: ..." -> ['red fox', 'blue fox', ...]. */
export function sheetCells(prompt) {
  const at = prompt.search(/Row 1\s*:/);
  if (at < 0) return [];
  let body = prompt.slice(at);
  const end = body.search(/\.\s+(Clean|Every|Each|All|Strictly|STRICT|Consistent|Uniform|No |Zero|NO )/);
  if (end > 0) body = body.slice(0, end);
  const cells = [];
  for (const row of body.split(/\|?\s*Row \d+\s*:/).filter(s => s.trim())) {
    for (const cell of row.split(/\(\d+\)/).map(s => s.trim().replace(/[;|.\s]+$/, '')).filter(Boolean)) cells.push(cell);
  }
  return cells;
}

// Phrases that describe how an image was drawn, not what it shows.
const BOILER = [
  /^consistent [^,]*? (sprite|art|illustration|icon|image) of /i,
  /,?\s*exact same proportions[^,;]*(across all \d+ frames)?/gi,
  /,?\s*same (proportions|palette|outfit)[^,;]*/gi,
];

/** The subject part of a single-image prompt: drop the art-direction prefix and the composition suffix. */
export function promptSubject(prompt) {
  let s = String(prompt);
  const colon = s.indexOf(': ');
  if (colon > 0 && colon < 400) s = s.slice(colon + 2);
  s = s.split(/,?\s*(isolated single|isolated on|centered with|on (a )?(solid|transparent|flat)|full-bleed|strictly (straight|orthographic)|clean isolated|no text|zero text|no watermark|uniform diffuse)/i)[0];
  return s.trim().replace(/[.,;\s]+$/, '');
}

export function cleanCell(cell) {
  let s = cell;
  for (const re of BOILER) s = s.replace(re, '');
  return s.trim().replace(/^[,;\s]+|[.,;\s]+$/g, '');
}

function* records(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return;
  if (Array.isArray(value)) { for (const v of value) yield* records(v, depth + 1); return; }
  if (typeof value.prompt === 'string' || value.title || value.name) yield value;
  for (const k of Object.keys(value)) if (value[k] && typeof value[k] === 'object') yield* records(value[k], depth + 1);
}

/** Map localPath -> { name, title, text } from every JSON manifest in `dir` (non-recursive). */
export function loadPrompts(dir) {
  const out = new Map();
  if (!dir || !existsSync(dir)) return out;
  const put = (path, info) => {
    const key = norm(path);
    const prev = out.get(key) ?? {};
    out.set(key, { ...prev, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) });
  };
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json') || !statSync(join(dir, file)).isFile()) continue;
    let json;
    try { json = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch { continue; }
    for (const r of records(json)) {
      const prompt = typeof r.prompt === 'string' ? r.prompt : '';
      if (Array.isArray(r.outputs)) {
        const cells = prompt ? sheetCells(prompt).map(cleanCell) : [];
        r.outputs.forEach((o, i) => o?.out && put(o.out, { name: o.name, text: cells.length === r.outputs.length ? cells[i] : '' }));
        continue;
      }
      const path = r.out ?? r.output_path;
      if (typeof path !== 'string') continue;
      put(path, { name: r.name, title: r.title, text: prompt ? promptSubject(prompt) : r.description });
    }
  }
  return out;
}
