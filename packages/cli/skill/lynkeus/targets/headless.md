# Headless: hosts, --host-command, --jobs, limits

`headless init` installs jest, Testing Library and `lynkeus-headless` and writes the entry (an Expo Router app too); `headless doctor` lists native modules still to mock. Then:

- `case run --host`: a host per job (`--jobs N`), each on a free port of its own, stopped after. It and `--on headless` keep it, reset between cases; module-scope state (a store, a flag set at import) survives: `--fresh-hosts` gives each case its own. `--host-command 'LYNKEUS_PORT={port} {lynkeus} headless start'`: your command, a host per case (`{lynkeus}` this CLI, `{port}` where it dials, `{job}` the job; `--keep-hosts` keeps it).
- A host that dies or passes `--host-heap` percent of its heap is started again before the next case.

Headless cannot tell you about real native views and gestures, a WebView's content, native crashes, pixels, or something scrolling out of the window (rendered rows stay: such an `absent` check is unsupported there, or, in a list with no testID, fails saying so): run those cases on a device.

A FlatList or SectionList renders its first rows (`initialNumToRender`) until it is scrolled, and `app.see` does not scroll here: reach a row further down with `app.wait: { target, scroll: true }`. A jump the app makes (`scrollToIndex`, `scrollToLocation`) moves nothing.
