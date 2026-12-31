// Pure text-matching helpers: turn noisy OCR output into a card name / printing.

export const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/æ/gi, 'ae').replace(/œ/gi, 'oe').replace(/ß/g, 'ss').toLowerCase().replace(/['’`]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const grams = s => {
  const p = ` ${s} `, out = new Set();
  for (let i = 0; i < p.length - 1; i++) out.add(p.slice(i, i + 2));
  return out;
};

export function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]));
    prev = cur;
  }
  return prev[b.length];
}

function add({ exact, list, inv }, printed, name, lang) {
  const key = norm(printed), old = exact.get(key);
  // The same translated name can exist in several languages; English always wins.
  if (old?.name === name && lang && old.langs.length && !old.langs.includes(lang)) old.langs.push(lang);
  if (!key || old) return;
  const g = grams(key), entry = { key, name, printed, langs: lang ? [lang] : [], n: g.size };
  exact.set(key, entry);
  const id = list.push(entry) - 1;
  for (const x of g) (inv.get(x) ?? inv.set(x, []).get(x)).push(id);
}

export function buildIndex(names) {
  const idx = { exact: new Map(), list: [], inv: new Map() };
  for (const n of names) add(idx, n, n);
  // Double-faced and split cards: only one half is printed in the title bar.
  for (const n of names) if (n.includes(' // ')) for (const f of n.split(' // ')) add(idx, f, n);
  return idx;
}

// `lines` are "printed name<TAB>English name".
export function addForeign(idx, lines, lang) {
  for (const l of lines) {
    const [printed, name] = l.split('\t');
    if (name) add(idx, printed, name, lang);
  }
}

function fuzzy(idx, q) {
  const counts = new Uint16Array(idx.list.length), g = grams(q);
  for (const x of g) for (const id of idx.inv.get(x) ?? []) counts[id]++;
  const top = [];
  for (let id = 0; id < counts.length; id++) {
    const d = 2 * counts[id] / (g.size + idx.list[id].n);
    if (d > 0.5) top.push([d, id]);
  }
  let best = null;
  for (const [, id] of top.sort((a, b) => b[0] - a[0]).slice(0, 15)) {
    const c = idx.list[id];
    const r = 1 - lev(q, c.key) / Math.max(q.length, c.key.length);
    if (!best || r > best.r) best = { r, entry: c };
  }
  return best;
}

// Mana symbols and frame edges OCR as junk at either end, so try token windows too.
export function matchLine(idx, line) {
  const words = norm(line).split(' ').filter(Boolean).slice(0, 12);
  const total = words.join('').length;
  if (total < 3) return null;
  let best = null;
  const seen = (q, r, { name, printed, langs }) => {
    const score = r * (0.7 + 0.3 * q.replace(/ /g, '').length / total);
    if (!best || score > best.score) best = { name, printed, langs, score };
  };
  for (let i = 0; i < Math.min(4, words.length); i++)
    for (let j = words.length; j > i; j--) {
      const q = words.slice(i, j).join(' ');
      if (q.length < 3) continue;
      if (idx.exact.has(q)) { seen(q, 1, idx.exact.get(q)); continue; }
      if (q.length < 5 || (words.length - j > 3 && j - i > 5)) continue;
      const f = fuzzy(idx, q);
      if (f) seen(q, f.r, f.entry);
    }
  return best;
}

export function matchText(idx, text, min = 0) {
  let best = null;
  for (const line of text.split('\n')) {
    const m = matchLine(idx, line);
    if (m && m.score >= min && (!best || m.score > best.score)) best = m;
  }
  return best;
}

const LANGS = 'EN|DE|FR|IT|ES|SP|PT|JA|JP|KO|KR|RU|CS|CT|ZHS|ZHT|PH';

// The collector line, e.g. "R 0122 / MH2 • EN  ARTIST" or "122/303 R".
export function parseCollector(text, setCodes) {
  const up = text.toUpperCase();
  // A number after a slash is the set total, not the card number.
  const numbers = [...new Set([...up.matchAll(/(?<![A-Z0-9]|\/\s?)(\d{1,4})(?![A-Z0-9])/g)]
    .map(m => String(+m[1])).filter(n => n !== '0'))];
  const tokens = [...new Set(up.match(/[A-Z0-9]{3,5}/g) ?? [])];
  const sets = tokens.filter(t => setCodes.has(t.toLowerCase())).map(t => t.toLowerCase());
  const m = up.match(new RegExp(`\\b([A-Z0-9]{3,5})\\b[^A-Z0-9\\n]{1,4}(?:${LANGS})\\b`));
  const strongSet = m && setCodes.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
  return { numbers, tokens, sets, strongSet };
}

// Returns the one printing the collector line proves, or null.
export function pickPrint(prints, c) {
  const scored = prints.map(p => {
    const num = c.numbers.includes(p.collector_number.replace(/\D+$/, ''));
    const set = p.set.toUpperCase();
    const setScore = c.tokens.includes(set) ? 2
      : c.tokens.some(t => t.length === set.length && lev(t, set) === 1) ? 1 : 0;
    return { p, num, setScore };
  });
  for (const ok of [s => s.num && s.setScore === 2, s => s.num && s.setScore === 1]) {
    const hit = scored.filter(ok);
    if (hit.length === 1) return hit[0].p;
    if (hit.length) return null;
  }
  // The set code next to a language code reads reliably even when the number does not.
  const inSet = prints.filter(p => p.set === c.strongSet);
  return inSet.length === 1 ? inSet[0] : null;
}
