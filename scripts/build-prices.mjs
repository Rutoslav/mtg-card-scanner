// Downloads Cardmarket's public daily price guide and splits it into 256 small
// files, so the phone fetches a few KB per card instead of 27 MB.
import { mkdir, writeFile } from 'node:fs/promises';

const URL_ = 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json';
const out = new URL('../site/prices/', import.meta.url);
const res = await fetch(URL_);
if (!res.ok) throw new Error(`Price guide: HTTP ${res.status}`);
const guide = await res.json();
const singles = guide.priceGuides.filter(p => p.idCategory === 1);
if (singles.length < 50000) throw new Error(`Only ${singles.length} singles; format changed?`);

const F = ['trend', 'low', 'avg1', 'avg7', 'avg30'];
const shards = Array.from({ length: 256 }, () => ({}));
for (const p of singles)
  shards[p.idProduct % 256][p.idProduct] =
    [...F.map(f => p[f] ?? null), ...F.map(f => p[`${f}-foil`] ?? null)];

await mkdir(out, { recursive: true });
await Promise.all(shards.map((p, i) =>
  writeFile(new URL(`${i}.json`, out), JSON.stringify({ date: guide.createdAt, p }))));
console.log(`${singles.length} singles, dated ${guide.createdAt}`);
