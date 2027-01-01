import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeKept, failureBeforePass, keptCaseFailure, keptFailure, noteCaseEnd, noteEdited, noteRunStart, overlappingRuns } from '../../runtime.js';
import { foldWhy, knownNoiseProblem, notePrinted, noisy, saidInSession } from '../whyNoise.js';

const why = [
  '  • this host has no network: GET /api/v1/apps/ckz1abcd2efgh3ijkl4mnop5q never left it (it reaches only this machine)',
  '  • #card-banner is not on screen; nearest there: #card-intro',
].join('\n');

test('a reason said in full once in the session is said in one line after the rest, ids aside', () => {
  const session = new Set<string>();
  assert.equal(foldWhy(why, { session }), why);
  const again = foldWhy(why.replace('ckz1abcd2efgh3ijkl4mnop5q', 'ckq1zz9lp00n0ii0c2putx8ab').replace('card-banner', 'card-footer'), { session });
  assert.match(again, /^ {2}• #card-footer is not on screen/);
  assert.match(again, /\n {2}· said earlier in this session, left out: this host has no network$/);
  // Verbose is read for the whole screen, run after run: a repeated reason is folded there too.
  const verbose = foldWhy(why, { session, verbose: true });
  assert.match(verbose, /\n {2}· said earlier in this session, left out: this host has no network$/);
  // What the step looked for is this failure's own reason: in full, however often it failed so.
  assert.match(verbose, /^ {2}• #card-banner is not on screen; nearest there: #card-intro/);
});

test('a notice is said in full once a session: from the answer that reached the caller with it, ids and counts aside', () => {
  const line = '3 request(s) off this machine got no answer, as this host has no network: auth.example.com';
  assert.equal(saidInSession(line.replace(/^\d+ /, ''), line), false);
  notePrinted('an answer without it');
  assert.equal(saidInSession(line.replace(/^\d+ /, ''), line), false);
  notePrinted(`— requests:\n    ${line}`);
  assert.equal(saidInSession('1 request(s) off this machine got no answer, as this host has no network: auth.example.com'.replace(/^\d+ /, '')), true);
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

test('a reason counts as said only once an answer that reached the caller held it in full', () => {
  const reason = '  • the orders endpoint answered 404 Not found for GET /api/orders/latest';
  // Folded inside a run whose text its caller cut to a line per case: not said.
  assert.equal(foldWhy(reason, { session: new Set() }), reason);
  notePrinted('❌ ios  open-order — failed at step 4: press #open-order');
  assert.equal(foldWhy(reason), reason);
  notePrinted(`— why:\n  ${reason}`);
  assert.match(foldWhy(reason), /said earlier in this session, left out/);
  notePrinted('');
});

test('why with a case gives the step’s own cause and the screen, however often its reasons were said', (t) => {
  const reason = '  • GET /api/orders/latest answered 404 Not found';
  t.after(noteRunStart());
  noteCaseEnd(
    { case: 'open-order', lane: 'FastSim iOS' },
    {
      at: Date.now(),
      failed: 'press #open-order: the press changed nothing',
      error: 'the press changed nothing\nthe button is inert: disabled while the order loads',
      screen: 'Orders.Detail\nbutton #open-order "Open"\ntext "Not found"',
      why: reason,
    },
  );
  notePrinted(`— why:\n${foldWhy(reason)}`);
  const kept = keptCaseFailure('open-order');
  assert.ok(kept && kept !== 'passed');
  const text = describeKept(kept, true);
  assert.match(text, /the last failure of open-order on FastSim iOS failed at press #open-order/);
  assert.match(text, /\n {4}the button is inert: disabled while the order loads/);
  assert.match(text, /screen at the failure:\n {4}Orders\.Detail\n {4}button #open-order "Open"/);
  assert.match(text, /said earlier in this session/);
});

test('a case that passed on its second attempt keeps what the first failed at, until it passes again', (t) => {
  t.after(noteRunStart());
  const c = { case: 'retried', target: 'fastsim:ios' };
  noteCaseEnd(c, { at: 1, failed: 'press #pay: nothing' });
  noteCaseEnd(c);
  assert.equal(keptCaseFailure('retried'), 'passed');
  assert.equal(failureBeforePass('retried')?.failed, 'press #pay: nothing');
  assert.equal(failureBeforePass('retried', 'headless'), undefined);
  noteCaseEnd(c);
  assert.equal(failureBeforePass('retried'), undefined);
});

test('why says first that the case was edited since it last passed, in its own session', (t) => {
  t.after(noteRunStart());
  const c = { case: 'edited', target: 'fastsim:ios' };
  noteCaseEnd(c, { at: Date.now() + 1000, failed: 'app.see Sent: not on screen', why: '  • "Sent" is not on screen' });
  noteEdited('edited', 'fastsim:ios', 'this case changed since it last passed here (…): step 2 was "a", now "b"');
  noteEdited('edited', 'fastsim:android', 'another lane');
  for (const kept of [keptCaseFailure('edited'), keptFailure()]) {
    assert.ok(kept && kept !== 'passed' && !('passed' in kept));
    assert.match(describeKept(kept), /\n {2}• this case changed since it last passed here[^\n]*\n {2}• "Sent" is not on screen/);
  }
});

test('why with no target, after runs that overlapped, says so and names the other failures; one run alone says nothing', (t) => {
  const alone = noteRunStart();
  noteCaseEnd({ case: 'mine', target: 'headless' }, { at: 1, failed: 'press #pay: nothing' });
  assert.equal(overlappingRuns('mine'), undefined);
  // Another agent's run begins on the same server while the first goes on.
  const other = noteRunStart();
  t.after(other);
  t.after(alone);
  noteCaseEnd({ case: 'theirs', target: 'headless' }, { at: 2, failed: 'app.see Home: not on screen' });
  const kept = keptFailure();
  assert.ok(kept && 'case' in kept && kept.case === 'theirs');
  assert.match(overlappingRuns('theirs') ?? '', /2 runs overlapped on this server, so this may be another run's; also failed: mine\. For yours, name it/);
  // Once both have ended, the next run stands alone.
  alone();
  other();
  const next = noteRunStart();
  t.after(next);
  assert.equal(overlappingRuns(), undefined);
  assert.equal(keptFailure(), undefined);
});
