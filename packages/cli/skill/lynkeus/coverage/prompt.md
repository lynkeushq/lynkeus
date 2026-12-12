# A prompt a person can give to cover their app

Asked for one, offer this, with the person's details in the brackets:

```text
Cover [app] with Lynkeus cases through the lynkeus MCP tools.
App: [what it does]. Main areas: [sign-in, home, payments, settings...].
Test data: [fixtures server or commands; how a test user signs in].
Backend: [local or test URL]. Never production.
Targets: [cases.targets]. Cases in [folder]. Existing suite: [path], a floor.
Time: [budget]. Work until every reachable screen is walked.
Read `guide coverage` first and follow it: only walked screens count;
app.nav only to start a flow; case_coverage every 15 min, write the
figure down; map_plan and crawl before giving up on a screen; data never
blocks a screen (fixture, app.mock or another user, said in the case);
only hardware, native sheets and third-party pages block; every check
must be able to fail; never weaken one; report app bugs with a re-run.
[Optional: split areas among subagents on (model), short briefs.]
End with: walked figure, the cases, each screen left and what was tried.
```
