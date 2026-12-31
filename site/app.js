import { addForeign, buildIndex, matchText, norm, parseCollector, pickPrint } from './match.js';

const $ = id => document.getElementById(id);
const API = 'https://api.scryfall.com';
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js';
const say = t => { $('status').textContent = t; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- Scryfall ---------- */
let lastCall = 0;
async function scry(url) {
  const wait = lastCall + 110 - Date.now(); // Scryfall asks for max ~10 requests/s
  lastCall = Math.max(Date.now(), lastCall + 110);
  if (wait > 0) await sleep(wait);
  const r = await fetch(url.startsWith('http') ? url : API + url, { headers: { Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Scryfall HTTP ${r.status}`);
  return r.json();
}

// Name and set lists, cached for a day so repeat visits start fast.
async function daily(key, load) {
  try {
    const c = JSON.parse(localStorage.getItem(key));
    if (c && Date.now() - c.t < 864e5) return c.v;
  } catch {}
  const v = await load();
  try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch {}
  return v;
}

let index, names, sets;
const loadLists = once(async () => {
  names = await daily('names', async () => (await scry('/catalog/card-names')).data);
  sets = new Map(await daily('sets', async () => (await scry('/sets')).data.map(s => [s.code, s.icon_svg_uri])));
  index = buildIndex(names);
});

// Translated names are ~2 MB, so they arrive behind the English ones, in small
// slices that keep the camera smooth.
const LANG = { fr: 'French', de: 'German', it: 'Italian', es: 'Spanish', pt: 'Portuguese' };
const loadForeign = once(async () => {
  await loadLists();
  const own = navigator.languages.map(l => l.slice(0, 2));
  const order = Object.keys(LANG).sort((a, b) => own.includes(b) - own.includes(a));
  for (const l of order) {
    const r = await fetch(`names/${l}.txt`);
    if (!r.ok) throw new Error(`names/${l}: HTTP ${r.status}`);
    const lines = (await r.text()).split('\n');
    for (let i = 0; i < lines.length; i += 1500) {
      addForeign(index, lines.slice(i, i + 1500), l);
      await sleep(0);
    }
  }
});

// Printings that exist in the card's language come first. Cardmarket IDs sit on the
// English record, so use that one unless the printing is foreign-only (e.g. FBB).
async function getPrints(name, langs = []) {
  const [en, local] = await Promise.all([search(name, ''),
    langs.length ? search(name, ` (${langs.map(l => `lang:${l}`).join(' or ')})`) : []]);
  const key = p => `${p.set}/${p.collector_number}`;
  const byKey = new Map(en.map(p => [key(p), p]));
  const first = new Map(local.map(p => [key(p), byKey.get(key(p)) ?? p]));
  return { prints: [...first.values(), ...en.filter(p => !first.has(key(p)))], local: first.size };
}

async function search(name, extra) {
  let url = `/cards/search?unique=prints&order=released&q=${encodeURIComponent(`!"${name}" game:paper${extra}`)}`;
  const out = [];
  while (url) {
    const page = await scry(url);
    if (!page) break;
    out.push(...page.data);
    url = page.has_more ? page.next_page : null;
  }
  return out;
}

// Share one in-flight attempt, but allow a retry after a failure.
function once(fn) {
  let p;
  return () => p ??= fn().catch(e => { p = null; throw e; });
}

/* ---------- OCR ---------- */
const getOcr = once(async () => {
  const T = (await import(TESS)).default;
  const w = await T.createWorker('eng');
  await w.setParameters({ tessedit_pageseg_mode: '6' });
  return w;
});
const read = async canvas => (await (await getOcr()).recognize(canvas)).data.text;

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.round(w); c.height = Math.round(h);
  return c;
}

// Cut a region (fractions of the card) out, enlarge it and stretch its contrast.
// `dark` uses the darkest colour channel, which lifts text off red, blue and green title bars.
function strip(card, [x, y, w, h], outW, dark) {
  const sw = w * card.width, sh = h * card.height;
  const c = canvasOf(outW, outW * sh / sw), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(card, x * card.width, y * card.height, sw, sh, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data, hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) hist[p[i] = dark ? Math.min(p[i], p[i + 1], p[i + 2]) : (p[i] * 3 + p[i + 1] * 6 + p[i + 2]) / 10 | 0]++;
  const n = p.length / 4;
  let lo = 0, hi = 255;
  for (let s = 0; (s += hist[lo]) < n * .02 && lo < 254;) lo++;
  for (let s = 0; (s += hist[hi]) < n * .02 && hi > lo + 1;) hi--;
  for (let i = 0; i < p.length; i += 4) {
    p[i] = p[i + 1] = p[i + 2] = Math.max(0, Math.min(255, (p[i] - lo) * 255 / (hi - lo)));
  }
  g.putImageData(d, 0, 0);
  return c;
}
const TITLE = [.04, .03, .8, .085];
// Successive attempts vary crop, size and channel; what defeats one often suits another.
const TRIES = [[TITLE, 500, true], [TITLE, 1000, false], [[.04, .045, .8, .05], 1000, true], [TITLE, 1000, true]];
const BOTTOM = [.03, .915, .5, .07];

async function readCollector(card) {
  return parseCollector(await read(strip(card, BOTTOM, 1100)), sets);
}

/* ---------- Comparing the photo with each printing ---------- */
const TW = 48, TH = 67;
function thumb(src) {
  const c = canvasOf(TW, TH), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, TW, TH);
  return g.getImageData(0, 0, TW, TH).data;
}
function similarity(a, b) {
  let best = -1;
  const clamp = (v, max) => v < 0 ? 0 : v > max ? max : v;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    let total = 0;
    for (let ch = 0; ch < 3; ch++) {
      let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
      for (let y = 1; y < TH - 1; y++) for (let x = 1; x < TW - 1; x++) {
        const u = a[(clamp(y + dy, TH - 1) * TW + clamp(x + dx, TW - 1)) * 4 + ch], v = b[(y * TW + x) * 4 + ch];
        n++; sa += u; sb += v; aa += u * u; bb += v * v; ab += u * v;
      }
      total += (n * ab - sa * sb) / (Math.sqrt((n * aa - sa * sa) * (n * bb - sb * sb)) || 1);
    }
    best = Math.max(best, total / 3);
  }
  return best;
}
const imgOf = (p, size) => (p.image_uris ?? p.card_faces?.[0]?.image_uris)?.[size];
async function rankByLook(card, prints) {
  const ref = thumb(card);
  const scored = await Promise.all(prints.map(async (p, i) => {
    let s = -1;
    if (i < 80 && imgOf(p, 'small')) try {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.src = imgOf(p, 'small');
      await im.decode();
      s = similarity(ref, thumb(im));
    } catch {}
    return { p, s };
  }));
  return scored.sort((a, b) => b.s - a.s);
}

/* ---------- Identify ---------- */
// `card` is a canvas cropped to the card, or null when only the name is known.
// `text` is OCR of a whole photo, used for the set code when there is no crop.
async function identify({ name, printed, langs = [] }, card, text) {
  say(`Found ${printed ?? name}. Checking the set…`);
  const [{ prints, local }, col] = await Promise.all([getPrints(name, langs), card ? readCollector(card) : text ? parseCollector(text, sets) : null]);
  if (!prints.length) throw new Error(`No paper printing of ${name} found.`);
  let pick = col && pickPrint(prints, col), sure = 'read';
  let ordered = prints;
  if (!pick && prints.length === 1) { pick = prints[0]; sure = 'only'; }
  if (!pick && card) {
    say('Comparing with every printing…');
    // Collector evidence that is not conclusive still narrows the visual match.
    const inSet = prints.filter(p => p.set === col.strongSet);
    const hint = inSet.length ? inSet : prints.filter(p => col.numbers.includes(p.collector_number));
    const inLang = prints.slice(0, local).filter(p => !hint.includes(p));
    const rest = prints.slice(local).filter(p => !hint.includes(p));
    const ranked = [];
    for (const group of [hint, inLang, rest]) ranked.push(...await rankByLook(card, group));
    ordered = ranked.map(r => r.p);
    pick = ordered[0]; sure = 'look';
  }
  if (!pick) { pick = prints[0]; sure = 'none'; }
  showResult(pick, ordered, sure, langs.length ? `${langs.map(l => LANG[l]).join(' or ')}: ${printed}` : '');
}

/* ---------- Camera ---------- */
let stream, run = 0;
const video = $('video');

function layoutGuide() {
  const s = $('stage').getBoundingClientRect();
  $('guide').style.width = Math.min(s.width * .88, (s.height - 28) * 63 / 88) + 'px';
}
addEventListener('resize', layoutGuide);
layoutGuide();

function grab() {
  const s = $('stage').getBoundingClientRect(), g = $('guide').getBoundingClientRect();
  const k = Math.max(s.width / video.videoWidth, s.height / video.videoHeight); // object-fit: cover
  const ox = (s.width - video.videoWidth * k) / 2, oy = (s.height - video.videoHeight * k) / 2;
  const c = canvasOf(g.width / k, g.height / k);
  c.getContext('2d').drawImage(video, (g.left - s.left - ox) / k, (g.top - s.top - oy) / k,
    c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

async function startCamera() {
  const me = ++run;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
    const got = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false,
    });
    if (me !== run) return got.getTracks().forEach(t => t.stop());
    stream = got;
    video.srcObject = stream;
    await video.play();
  } catch (e) {
    $('intro').hidden = false;
    return say(e.name === 'NotAllowedError'
      ? 'Camera access is blocked. Allow it in your browser settings, or use a photo.'
      : 'The camera could not start. Use a photo or type the name.');
  }
  $('intro').hidden = true;
  say('Loading card reader (a few MB the first time)…');
  try { await Promise.all([getOcr(), loadLists()]); }
  catch { if (me === run) { stopCamera(); $('intro').hidden = false; say('Could not load the card reader. Check your connection and start again.'); } return; }
  loadForeign().catch(() => {}); // English scanning works without it; retried next start
  if (me === run) scanLoop(me);
}
function stopCamera() {
  run++;
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  $('guide').classList.remove('lock');
}

async function scanLoop(me) {
  say('Fit the card inside the frame');
  let prevName, prevCol;
  for (let n = 0; me === run; n++) {
    try {
      const card = grab();
      const m = matchText(index, await read(strip(card, ...TRIES[n % TRIES.length])));
      if (me !== run) return;
      if (m && m.score >= .78) {
        if (m.score >= .95 || m.name === prevName) {
          $('guide').classList.add('lock');
          await identify(m, card);
          return;
        }
        prevName = m.name;
      } else if (n % 3 === 2) {
        // Foreign-language cards: the title is not in the list, but set + number still is.
        const c = await readCollector(card);
        const key = c.strongSet && c.numbers[0] && `${c.strongSet}/${c.numbers[0]}`;
        if (me !== run) return;
        if (key && key === prevCol) {
          const p = await scry('/cards/' + key);
          if (p) return showResult(p, (await getPrints(p.name)).prints, 'read');
        }
        prevCol = key;
      }
      if (n === 10) say('Still looking. Avoid glare and hold the title in the top box.');
    } catch (e) {
      if (me !== run) return;
      $('guide').classList.remove('lock');
      say(navigator.onLine ? 'Lookup failed. Trying again…' : 'You are offline. Reconnect to look up cards.');
      await sleep(2500);
    }
    await sleep(60);
  }
}

/* ---------- Photo and typed search ---------- */
$('photo').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  stopCamera();
  $('intro').hidden = false;
  say('Reading photo…');
  try {
    await Promise.all([getOcr(), loadLists(), loadForeign().catch(() => {})]);
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = canvasOf(bmp.width * k, bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const cropped = Math.abs(c.width / c.height - 63 / 88) < .04;
    let m = null, text = '';
    for (const dark of [false, true]) {
      if (cropped) m = matchText(index, await read(strip(c, TITLE, 1000, dark)), .78);
      if (!m) m = matchText(index, text = await read(strip(c, [0, 0, 1, 1], Math.max(1200, c.width), dark)), .85);
      if (m) break;
    }
    if (!m) return say('No card name found. Try a closer, sharper photo or type the name.');
    await identify(m, cropped ? c : null, text);
  } catch { say('That photo could not be read. Check your connection or try another.'); }
};

$('q').oninput = async () => {
  const q = norm($('q').value);
  try { await loadLists(); } catch { return say('Could not load the card list. Check your connection.'); }
  if (norm($('q').value) !== q) return;
  const hits = q.length < 2 ? [] : names.map(n => [norm(n).indexOf(q), n]).filter(h => h[0] >= 0)
    .sort((a, b) => (a[0] > 0) - (b[0] > 0) || a[1].length - b[1].length).slice(0, 8);
  $('hits').replaceChildren(...hits.map(([, n]) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.textContent = n;
    b.onclick = () => {
      stopCamera();
      $('intro').hidden = false;
      identify({ name: n }, null).catch(() => say('Lookup failed. Check your connection and try again.'));
    };
    li.append(b);
    return li;
  }));
};
$('q').onkeydown = e => { if (e.key === 'Enter') $('hits').querySelector('button')?.click(); };

/* ---------- Result ---------- */
const eur = v => v == null ? '–' : new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' }).format(v);
const SURE = {
  read: ['Set and number read from the card'],
  only: ['The only paper printing'],
  look: ['Closest visual match. Compare the set symbol and pick another below if it differs.', 1],
  none: ['Newest printing shown. Pick yours below.', 1],
  user: ['Printing chosen by you'],
};
let shown;

function showResult(pick, prints, sure, printed = '') {
  $('printed').textContent = printed;
  $('printed').hidden = !printed;
  stopCamera();
  say('');
  $('hits').replaceChildren();
  $('q').value = '';
  $('scan').hidden = true;
  $('result').hidden = false;
  $('ph').textContent = prints.length === 1 ? '1 printing' : `${prints.length} printings`;
  const list = [pick, ...prints.filter(p => p.id !== pick.id)];
  const draw = n => {
    $('prints').replaceChildren(...list.slice(0, n).map(p => {
      const b = document.createElement('button'), im = new Image(), t = document.createElement('span');
      im.loading = 'lazy'; im.alt = ''; im.src = imgOf(p, 'small') ?? '';
      t.textContent = `${p.set_name} #${p.collector_number}`;
      b.dataset.id = p.id;
      b.setAttribute('aria-pressed', p.id === shown?.id);
      b.append(im, t);
      b.onclick = () => { showPrint(p, 'user'); scrollTo({ top: 0 }); };
      return b;
    }));
    $('more').hidden = n >= list.length;
  };
  showPrint(pick, sure);
  draw(12);
  $('more').onclick = () => draw(Infinity);
  scrollTo(0, 0);
  $('name').focus({ preventScroll: true });
}

function showPrint(p, sure) {
  shown = p;
  $('img').src = imgOf(p, 'normal') ?? '';
  $('img').alt = p.name;
  $('name').textContent = p.name;
  $('icon').hidden = !sets?.get(p.set);
  $('icon').src = sets?.get(p.set) ?? '';
  $('set').textContent = p.set_name;
  $('meta').textContent = `${p.set.toUpperCase()} #${p.collector_number}, ${p.rarity}, ${p.released_at.slice(0, 4)}`;
  $('sure').textContent = SURE[sure][0];
  $('sure').className = SURE[sure][1] ? 'check' : '';
  for (const b of $('prints').children) b.setAttribute('aria-pressed', b.dataset.id === p.id);
  loadPrice(p);
}

async function loadPrice(p) {
  $('price').textContent = 'Loading price…';
  let row, date;
  if (p.cardmarket_id) try {
    const r = await fetch(`prices/${p.cardmarket_id % 256}.json`);
    if (r.ok) { const j = await r.json(); row = j.p[p.cardmarket_id]; date = j.date; }
  } catch {}
  if (shown !== p) return;
  // Without the price guide, Scryfall still carries Cardmarket's trend price.
  const live = !!row;
  row ??= [+p.prices.eur || null, , , , , +p.prices.eur_foil || null];
  const has = o => row.slice(o, o + 5).some(v => v != null);
  const kinds = [['Non-foil', 0], ['Foil', 5]].filter(([k, o]) => has(o) && p.finishes.some(f => (f === 'nonfoil') === (o === 0)));
  drawPrice(p, row, kinds, kinds[0]?.[1], live, date);
}

function drawPrice(p, row, kinds, o, live, date) {
  const box = $('price');
  box.replaceChildren();
  const el = (tag, text, cls, parent = box) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    parent.append(e);
    return e;
  };
  if (o == null) el('p', 'No Cardmarket price for this printing.');
  else {
    const tabs = el('div', null, 'tabs');
    for (const [k, off] of kinds) {
      const b = el('button', k, '', tabs);
      b.setAttribute('aria-pressed', off === o);
      b.onclick = () => drawPrice(p, row, kinds, off, live, date);
    }
    const [trend, low, d1, d7, d30] = row.slice(o, o + 5);
    el('p', 'Cardmarket trend price', 'dim');
    const big = el('div', null, 'big');
    el('b', eur(trend), '', big);
    if (trend != null && d30) {
      const pc = Math.round((trend / d30 - 1) * 100);
      el('span', pc === 0 ? 'Level with 30-day average' : `${pc > 0 ? '▲' : '▼'} ${Math.abs(pc)}% vs 30-day average`,
        pc > 0 ? 'up' : pc < 0 ? 'down' : '', big);
    }
    if (live) {
      const bars = el('div', null, 'bars'), max = Math.max(d30 ?? 0, d7 ?? 0, d1 ?? 0) || 1;
      for (const [k, v] of [['30-day average', d30], ['7-day average', d7], ['1-day average', d1]]) {
        el('span', k, '', bars);
        el('span', null, '', bars).style.width = `${(v ?? 0) / max * 100}%`;
        el('span', eur(v), '', bars);
      }
      el('p', `Cheapest listing ${eur(low)}, any condition or language.`, 'dim');
      el('p', `Prices from ${new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.`, 'dim');
    } else el('p', 'Only the trend price is available right now.', 'dim');
  }
  const url = p.purchase_uris?.cardmarket;
  if (url) {
    const a = el('a', 'Open on Cardmarket', '', el('p'));
    a.href = url; a.target = '_blank'; a.rel = 'noopener';
    a.parentNode.style.marginTop = '12px';
  }
}

$('start').onclick = startCamera;
$('next').querySelector('button').onclick = () => {
  $('result').hidden = true;
  $('scan').hidden = false;
  layoutGuide();
  startCamera();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) { stopCamera(); $('intro').hidden = false; say(''); }
});
loadLists().catch(() => {});
