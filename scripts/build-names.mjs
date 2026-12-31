// Official translated card names from MTGJSON, one small text file per language:
// "printed name<TAB>English name" on each line.
import { mkdir, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const LANGS = { French: 'fr', German: 'de', Italian: 'it', Spanish: 'es', 'Portuguese (Brazil)': 'pt' };
const out = new URL('../site/names/', import.meta.url);
const res = await fetch('https://mtgjson.com/api/v5/AtomicCards.json.gz');
if (!res.ok) throw new Error(`MTGJSON: HTTP ${res.status}`);
const { data } = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())));

const lines = Object.fromEntries(Object.values(LANGS).map(l => [l, new Set()]));
for (const [english, faces] of Object.entries(data))
  for (const face of faces)
    for (const f of face.foreignData ?? []) {
      const printed = (f.faceName ?? f.name)?.trim();
      if (LANGS[f.language] && printed) lines[LANGS[f.language]].add(`${printed}\t${english}`);
    }
await mkdir(out, { recursive: true });
await Promise.all(Object.entries(lines).map(([l, s]) => {
  if (s.size < 15000) throw new Error(`Only ${s.size} names for ${l}; format changed?`);
  return writeFile(new URL(`${l}.txt`, out), [...s].join('\n'));
}));
console.log(Object.entries(lines).map(([l, s]) => `${l} ${s.size}`).join(', '));
