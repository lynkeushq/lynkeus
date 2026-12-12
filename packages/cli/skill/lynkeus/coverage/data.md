# A screen behind data: build the context in the case

Data never blocks a screen. When data shows or hides one (a flag, a promotion or campaign, a balance, a country, a status, an empty list), build the context that shows it inside that case:

1. A fixture that sets or clears the state, in `setup` (`fixtures_describe` with a word of the state). Clear a state as readily as you set one: a screen hidden while a promotion is active needs the promotion off.
2. An `app.mock` of the response: `patch` one field of a real answer (`can_serve: "no"`, a capability, an empty list), or a whole answer or error status for a screen shown only on failure.
3. Another user, country or locale whose data shows it.

- Say which one the case uses in its `description`; a mocked request reads `(mocked)` in the evidence.
- No fixture for a state: mock it, and note the fixture the fixtures server lacks.
- State every case sees (a global flag, a banner for all users): `exclusive: true`, and put it back in `teardown`. Shared state is a reason to run alone, never to skip the screen.
- A backend error on the way is a bug to report with its request; mock past it to reach the screens behind it, and say so.
- Coverage is bounded by the test-data tool: when several screens wait on states it lacks, tell the person those commands are what covers the app.
