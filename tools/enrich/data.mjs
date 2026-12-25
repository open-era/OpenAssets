// SPDX-License-Identifier: MIT
/** The rule data of tools/enrich/, read once. Every file is small, readable JSON. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const json = name => JSON.parse(readFileSync(here(name), 'utf8'));

export function loadRules(root) {
  const taxonomyFile = root ? `${root.replace(/[\\/]$/, '')}/catalog/_taxonomy.json` : here('../../catalog/_taxonomy.json');
  return {
    taxonomy: JSON.parse(readFileSync(existsSync(taxonomyFile) ? taxonomyFile : here('../../catalog/_taxonomy.json'), 'utf8')),
    packRules: json('pack-rules.json'),
    packs: json('packs.json'),
    words: json('words.json'),
    parts: json('parts.json'),
  };
}
