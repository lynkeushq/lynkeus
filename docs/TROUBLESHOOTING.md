# Troubleshooting

Headless-specific entries are in [HEADLESS.md](HEADLESS.md#troubleshooting).
After any failed `press`, `wait`, `type` or `nav`, Lynkeus already prints why;
`lynkeus why <target>` asks again at any moment.

**A press does nothing.** Read the screen first: the element may be covered
(`~covered` in the listing), disabled (`!disabled`), or not presented at all:
the header counts those (`3 hidden: 3 behind-overlay`) and `lynkeus screen --all`
lists them — they are in the tree but belong to a screen the app is not
showing, so close what is open or target something inside it. `--js` presses through the React
handler instead of the OS, which is a useful comparison, not a fix.

**`covered: the software keyboard is up`.** Nothing the app drew is over the
target, but a field still has the focus, so the keyboard covers what is below
it (FastSim and devices keep it open after typing). Close it with
`app.call: { command: dismissKeyboard }` before the step, or press something
outside the field.

**`app.type` says the target `is no text field`.** A PIN or amount keypad the
app draws as buttons takes presses, not keys: `app.press` each key.

**`+system` in the header, a `!` line about a view the app did not draw.** A
system alert, a permission prompt or a native SDK's sheet is in front of the
app. Its words are listed with `~system` when it runs in the app's process:
press its button by its text, or add it to `cases.interruptions`. When another
process draws it (iOS's "Save Password?" after a login form), nothing inside the
app can read or tap it: relaunch the app or answer it on the device, and sign
in through an app command so the suite does not meet it.

**`! the app went to the background` after a press.** The control opened a link
or another app; what the agent lists then is not what is on screen. Bring the
app back with `lynkeus os appstate active`. In a run, the case that left the app
there fails saying so, and the next case brings the app back to the front before
it starts (the way it launches it; a relaunch only if it does not come back).

**No keyboard on the simulator while typing.** `type` taps the field first,
so it is focused the way a person focuses it and the system keyboard comes up.
When it does not, the simulator is taking keys from the Mac instead: turn off
I/O → Keyboard → Connect Hardware Keyboard (or
`defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false`).

**A wait times out on a screen that is clearly there.** The route name comes
from the navigation adapter; check `lynkeus screen` for the real one. Without an
adapter there are no routes at all, only elements.

**A text target does not match.** `"text"` matches a control by exact label
first, then by substring; a paragraph matches only by exact text, so a word
inside running copy is never a target. `lynkeus why '"Continue"'` says whether
the text is a wording or an accent away. After a failed `app.see` of a text, `why`
names the closest text on that screen (`"Community" is not on screen; "Meet the
community" is (the text may have changed)`) and, when the app folder has
uncommitted changes, the file and line that took the text out.

**Everything is slow.** One process per step is the usual cause; use
`lynkeus session`. If a case waits seconds after login, it is your backend
answering, not the agent; `lynkeus requests` says so.

**Two runs fight over the port.** Set `LYNKEUS_PORT` on both the app (or the
host) and the driver; each pair is independent. `port` in `lynkeus.config.json`
sets the driver's default. `lynkeus status` names the process holding the port
(pid and command, from `lsof` and `ps`) and, for a Lynkeus CLI, its release and
the project folder it serves.

**Another project's server holds the port.** It cannot drive this project's
app: the app and the driver each prove the project token to the other with an
HMAC over fresh nonces, and each drops a peer whose proof is wrong. The driver
answers `An app dialed in … with another token and was refused`; the app logs
`lynkeus: the driver at ws://… does not hold this app's token` once and keeps
dialing until the port is free.

**The driver never attaches.** The app dials out to `localhost:8123` on iOS
and, on Android, `10.0.2.2:8123` (the emulator) and then `localhost:8123` (a phone on
USB, where the CLI's `adb reverse` forwards the port), every 100 ms for the first 3 s
and then at growing intervals up to 1.5 s. A phone needs `adb` and the CLI listening
before the app starts dialing; an iPhone is not supported. Check that
the build is a debug build, that `enabled` is true for this environment, and
that the token the app was built with is the `LYNKEUS_TOKEN` the driver reads.
`--attach-timeout <ms>` (or `attachTimeout` in the config) gives it longer;
`--launch --app <bundleId>` relaunches the app first.
When the error says *an app connected but did not answer*, the app dialled in
and stayed silent after the driver's token: it was bundled with another one.
Start Metro with the driver's `LYNKEUS_TOKEN` (`.lynkeus/token` or the
environment) and `--reset-cache`. With `LYNKEUS_DEVICE` set to an adb serial
(`emulator-5554`) the error is the attach one, not "no booted simulator".

**The app logs `lynkeus: the app passed a token and it is empty`.** The entry
reads `process.env.LYNKEUS_TOKEN` and nothing put a value there, so the agent
stays off rather than serve whoever connects. In a React Native app, add
`'lynkeus-agent/babel'` to the plugins in `babel.config.js` and start Metro
with `LYNKEUS_TOKEN` set, once with `--reset-cache`. In Expo the variable is
`EXPO_PUBLIC_LYNKEUS_TOKEN`.

**An overlay the app raises eats the screen.** A lock screen, a "rate us"
sheet, a forced-update wall: Lynkeus has no idea what yours looks like, on
purpose. Compose it from primitives in your own tooling (`lynkeus wait '#key-1'`,
`lynkeus press '#key-1'`, `lynkeus wait '#key-1' --gone`) and hand `smoke` and
`crawl` the same thing as `--overlay-when '#key-1' --overlay-flow
flows/keypad.json`.

**`map plan` has no directions.** The static graph only knows navigations it
can read from source. Run `lynkeus crawl` from the starting screen to add
observed edges, then ask again; `lynkeus map paths <Route>` shows what it
currently knows about the destination.

**`map changes` reports nothing.** It reads what `lynkeus screen --record` (or
`LYNKEUS_RECORD_SCREENS=1`) kept under `.lynkeus/screens/`; without recorded
screens there is nothing to compare.

**A long `case run` died and every case after one failed with "No app attached".**
With `--host`, the run starts the host again when it dies (out of memory, a
crash) and the failing case's reasons say how it ended, with its last words and
its log. Without `--host` the run does not own the host and cannot. If the
heap is the cause, `--host-heap <percent>` (60 by default) restarts the host
before a case when its heap is past that share of `heapLimitMb`;
`lynkeus call memory` reads it ([HEADLESS.md](HEADLESS.md)).

**Where is a run?** `lynkeus case status` from any terminal, or the live status
line under the run's output (`--progress none` turns it off). It reads
`progress.ndjson`; a run whose process is gone without finishing says
`stopped` ([CASES.md](CASES.md#following-a-long-run)).
