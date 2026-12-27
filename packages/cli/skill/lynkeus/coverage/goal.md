# Covering a whole app: what counts, the loop

Asked to cover an app, the goal is every screen a person can reach, walked by a passing case. Named flows and an existing suite are a floor, not the target.

- Only walked screens count: reached by a press, typing, a swipe or back from a screen cases already reach. `app.nav` starts a flow; one to the screen under test proves only that it renders. A deep link counts as walked: use it only where people really arrive by one (an email, a push, a wallet).
- The loop: `case_coverage`, then for the cheapest uncovered screen `case_new` with it (the way there, the fixtures to pick from), `map_plan` from the nearest walked screen when the draft has no way, `crawl` from there when the map has none (signed in: `crawl.login`). Write the case, `case_run` it on the project's targets, back to `case_coverage`.
- `map_show` with every screen of an area, in one call: testIDs, where each control leads, what enables or shows it, what opens the screen and when.
- Read the source only for what that leaves open: the shape of a response to mock.
- Every 15 minutes or so, call `case_coverage` and write the walked figure and the time down. Stop only when each screen left has a reason from the `blockers` section of this topic, quoted.
- A screen behind data is not done until the case builds that data: the `data` section of this topic.
