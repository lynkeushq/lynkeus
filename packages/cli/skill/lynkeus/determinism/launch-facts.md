# Launch facts: seed, locale, time zone, epoch

| Flag | Config (`launch` in `lynkeus.config.json`) | Environment |
|---|---|---|
| `--seed <text>` | `seed` | `LYNKEUS_SEED` |
| `--locale <tag>` (es-AR) | `locale` | `LYNKEUS_LOCALE` |
| `--time-zone <zone>` | `timeZone` | `LYNKEUS_TIME_ZONE` |
| `--epoch <iso or ms>` | `epoch` | `LYNKEUS_EPOCH` |

- They reach the app on a host the run starts (`--host`, `--host-command`, `--on headless|fastsim`). Headless feeds locale and zone to expo-localization, react-native-localize and `Intl`, and starts the clock at the epoch.
- A host started for one case gets the seed as `<seed>:<case id>`: `Math.random` differs between cases and repeats between runs.
- A case's own clock: `launch: { time: "12:00" }` (today, UTC unless it carries an offset) or `{ epoch }` in its frontmatter replaces the run's epoch for it alone, on FastSim and headless. A device keeps its clock; the case warns.
- An attached Simulator or emulator keeps its own language, zone, clock and `Math.random`; `run.json` lists them under `launch.unsupported` (warned only if flags set them), as for a FastSim that does not apply the locale. Pin its language with `os language <tag>`; a language the app stored itself wins: reset that too.
- With a seed, `{{random.letters}}` and `{{random.digits}}` repeat run to run.
