# A press does nothing

After a failed `press`, `wait`, `type` or `see`, the error already says why; `why <target>` asks again. Read that before reading the screen again. The element may be covered (`~covered` in `screen`), disabled (`!disabled`) or not presented (counted in the header as hidden; `screen --all` lists them): close what is open or target something inside it. A control that "moved while it was pressed" was pushed by content still loading above it: add `app.idle` before the press.

A press on a target still covered after its wait fails and names the cover (`covered by #sheet at x,y w×h`): close that, or `covered: true` (`--covered`) to tap it anyway. An `optional: true` press whose target is not in the tree is skipped as absent within 1 s; only a target in the tree (moving or covered) gets the whole `timeoutMs`.

`covered: the software keyboard is up` means nothing the app drew is over the target but a field still has the focus (FastSim and devices keep the keyboard open after typing): add `app.call: { command: dismissKeyboard }` before the step, or press something outside the field. `app.wait` on a control waits until it takes touches, as a press needs (a pager page still landing); one that stays inert times out saying so. `app.type` on a keypad the app draws as buttons (a PIN, an amount) fails and nothing is typed: press each key (`app.press: "1"`).
