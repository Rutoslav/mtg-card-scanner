import test from 'node:test';
import assert from 'node:assert/strict';
import { addForeign, buildIndex, matchText, parseCollector, pickPrint } from '../site/match.js';
const idx = buildIndex(['Lightning Bolt', 'Bolt Bend', 'Lightning Helix', 'Forest', 'Counterspell',
  'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki', "Urza's Saga", 'Sol Ring', 'Opt']);
const name = t => matchText(idx, t)?.name;
test('names survive OCR noise', () => {
  assert.equal(name('Lightning Bolt'), 'Lightning Bolt');
  assert.equal(name('| Lightnlng Boit @\n'), 'Lightning Bolt');
  assert.equal(name('Urza’s Saga 7'), "Urza's Saga");
  assert.equal(name('Fable of the Mirror-Breaker 2 @'), 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki');
  assert.equal(name('Opt o'), 'Opt');
  assert.equal(name('i Lightning Bol; LR RE a RG'), 'Lightning Bolt');
});
test('translated names lead to the English card', () => {
  const i = buildIndex(['Lightning Bolt', 'Counterspell', 'Forest', 'Delver']);
  addForeign(i, ['Foudre\tLightning Bolt', 'Contresort\tCounterspell', 'Forest\tDelver'], 'fr');
  addForeign(i, ['Relampago\tLightning Bolt'], 'es');
  addForeign(i, ['Relâmpago\tLightning Bolt'], 'pt');
  const m = matchText(i, '| Contresorl @');
  assert.deepEqual([m.name, m.printed, m.langs], ['Counterspell', 'Contresort', ['fr']]);
  assert.deepEqual(matchText(i, 'Relâmpago').langs, ['es', 'pt']);
  assert.deepEqual([matchText(i, 'Forest').name, matchText(i, 'Forest').langs], ['Forest', []]);
});
test('junk is not confidently matched', () => {
  assert.ok((matchText(idx, 'xqz wvk jjr')?.score ?? 0) < 0.6);
  assert.equal(matchText(idx, ''), null);
});
const sets = new Set(['mh2', 'clu', 'sta']);
test('collector lines', () => {
  const a = parseCollector('R 0122\nMH2 • EN  JOHN DOE', sets);
  assert.deepEqual([a.numbers, a.strongSet], [['122'], 'mh2']);
  assert.ok(parseCollector('141/284 U\nCLU + EN', sets).numbers.includes('141'));
  assert.deepEqual(parseCollector('013/264 C', sets).numbers, ['13']);
  assert.deepEqual(parseCollector('O1B/264 C', sets).numbers, []);
  assert.equal(parseCollector('THE ART • EN', sets).strongSet, null);
});
test('printing needs number and set evidence', () => {
  const prints = [{ set: 'clu', collector_number: '141' }, { set: 'sta', collector_number: '42' }, { set: 'sta', collector_number: '105' }];
  assert.equal(pickPrint(prints, parseCollector('141 U\nCLU EN', sets)), prints[0]);
  assert.equal(pickPrint(prints, parseCollector('0042\n5TA EN', sets)), prints[1]);
  assert.equal(pickPrint(prints, parseCollector('0042', sets)), null);
  assert.equal(pickPrint(prints, parseCollector('V Oil4)\nCLU « EN', sets)), prints[0]);
  assert.equal(pickPrint(prints, parseCollector('??\nSTA « EN', sets)), null);
});
