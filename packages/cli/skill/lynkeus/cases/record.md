# Draft a case from what the person does: record

When the person wants to show what to test, `record` with `action: start` returns at once; ask them to use the app on the Simulator, emulator or FastSim (a kit whose capabilities include `touch-trace`), then `action: stop` (`id`, `write: true` saves it). Your own presses meanwhile are recorded too. iOS's Save Password prompt after a typed sign-in is answered or relaunched past, as case runs do, and the draft relaunches past it `on: ios`.

The draft: a step per touch on its testID or text (`nth` when several match), what was typed into the focused field, `app.wait` for each screen and write it sent, the way to where it began, and a few `app.see` of where it ended.

Then:
- run it with `case_run` before relying on it, and fill its TODOs (masked fields, descriptions);
- delete commented touches (scrolls, controls with no testID or text) or replace them with `app.swipe`;
- keep only the checks the case is about.

Headless and a FastSim kit without `touch-trace` record no touches: drive with `press`, `type` and draft with `case_here`. A Simulator build must mount `auto()` (`init` does).
