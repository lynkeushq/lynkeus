# A text does not match, or a wait times out on a screen that is there

- A paragraph matches only by its whole text: `app.see` with `contains: true`. A capitalized bare word is a route (`'"Next"'` is the text). `why` names the closest text on screen, or, for a renamed control (`Log Out` to `Sign Out`), the new control of the same kind, nearest to the old place. A text no file of the app holds was renamed (or comes from the backend): `why` says so first, with the texts in its place, and lists a background app error after it as noise.
- A route name comes from the navigation adapter: `screen` shows the real one.
- `app.see: { text, absent: true }` fails while a longer text holds the words ("Card settings" for "Card"): check what went away by its testId.
- A testID by part: `{ testId: "-account-0", contains: true }`; a text never matches a testID (the error says when only one holds it).
- A request wait counts requests started after the step before it began; a screen that loads on arrival was answered earlier (the timeout says so): wait for what it shows, or `app.requests: mark` before opening it. No match at all: the timeout names the closest paths. `^GET .+/x$` works as a whole line.
