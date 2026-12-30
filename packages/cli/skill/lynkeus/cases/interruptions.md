# Interruptions: what may get in the way of any step

`cases.interruptions` in `lynkeus.config.json` names what may cover any step (a lock screen, a consent sheet) and how to get past it: `{ "see": "#unlock-keypad", "do": ["app.unlock"], "unless": "keypad" }`. Checked before a press, type, swipe or see, at every look of an `app.wait` and right after every wait ends (a sheet a screen opens on arrival), never inside its own `do`.

- A step that names its `see` (a wait for it, a press on it) or whose words match `unless` leaves it alone at every look: firing never depends on timing. `unless` is a regex (letter case ignored) tested anywhere in the step's targets, texts and testIDs (never routes or request paths): `pin` also catches `pin_code`; `\bpin\b` is the word alone.
- The output says `⤷ cases.interruptions[n] (…) was on screen: ran …` each time one runs; a failed step adds which ran during it, or which was left alone and why. Read that before pressing the keypad by hand.
