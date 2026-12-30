# Checks that verify something, and cases that pass every time

- A check must be able to fail. Once per new kind of check, break it on purpose (a wrong text, a wrong value) and see the case fail; a check that passes either way checks nothing.
- Check the result, not only the screen: the text or value the action produced, and, when it changed state, the backend with `assert` (an `inspect` fixture).
- After a press that should change something, wait for what it opens (`app.wait` the route or control). A press warned as "changed nothing" on a busy screen means: wait for what the screen loads first.
- Pagers and carousels that turn on their own: wait for idle, swipe with explicit `from`/`to` or press the page indicator, then wait for the page's own control.
- Never weaken a check to pass. A real app bug: keep the check, report the exact error and a re-run that confirms it, and mark the case `knownBug: { reason: "<why>", fails: "<part of that step or its error>" }`: failing there, it is listed apart and the run stays green; failing elsewhere is a new failure; passing, the run says to remove the mark.
- The order of two things on screen: `app.see: { text: "Newest", above: "#older-row" }` (or `below`), both in view.
- A case is done when it passes on the project's targets, run twice. A failure seen once is "not verified" until a re-run shows it again.
