import assert from 'node:assert/strict';
import { test } from 'node:test';

import { foldWhy, knownNoiseProblem, noisy } from '../whyNoise.js';

const why = [
  '  • this host has no network: GET /api/v1/apps/ckz1abcd2efgh3ijkl4mnop5q never left it (it reaches only this machine)',
  '  • #card-banner is not on screen; nearest there: #card-intro',
].join('\n');

test('a reason said in full once in the session is said in one line after the rest, ids aside', () => {
  const session = new Set<string>();
  assert.equal(foldWhy(why, { session }), why);
  const again = foldWhy(why.replace('ckz1abcd2efgh3ijkl4mnop5q', 'ckq1zz9lp00n0ii0c2putx8ab').replace('card-banner', 'card-footer'), { session });
  assert.match(again, /^ {2}• #card-footer is not on screen/);
  assert.match(again, /\n {2}· said earlier in this session, left out \(verbose repeats them\): this host has no network$/);
  assert.equal(foldWhy(why, { session, verbose: true }), why);
});

test('cases.knownNoise leaves out the reasons it names, by words or /regex/, and counts them', () => {
  const folded = foldWhy(why, { session: new Set(), noise: ['/no network: GET \\/api\\/v1\\/apps/'] });
  assert.doesNotMatch(folded, /no network/);
  assert.match(folded, /· 1 reason\(s\) cases\.knownNoise names left out/);
  assert.ok(noisy('Screen.CORNER_RADIUS', ['corner_radius']));
  assert.ok(!noisy('anything', ['/[/']));
  assert.equal(knownNoiseProblem(['blob-util', '/x/']), undefined);
  assert.match(knownNoiseProblem('blob-util') ?? '', /is a list/);
});
