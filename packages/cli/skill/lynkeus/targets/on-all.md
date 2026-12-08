# --on all, or named targets

```sh
npx lynkeus case run cases/sign-out.md --on all      # or --on ios,headless
```

`--on all` runs every target this machine has, instead of the project's (a missing one is named and fails nothing); `--on ios,headless` names them. One line per case per target. It never boots or installs anything: a Simulator or emulator that is off is listed as not available, so `--on all` is safe where devices must not be booted (name only host targets to leave running devices alone too). `ios` and `android` take turns (both apps dial the one driver port; run at once, a relaunch could land on the other's connection), hosts run beside them; `simulator` is whichever device app is attached; `fastsim` the last bundle. `--on` starts its own hosts, so it refuses `--host`, `--host-command`, `--keep-hosts` and `--ports`; `--jobs` gives each target that many, and an `exclusive` case runs alone across all of them.

Every host shares the app's backend. A local development server often serves about 2 apps at once; past that, requests take seconds or answer 503/429 and presses time out, so more jobs make the run slower and flakier. Time `--jobs 1` and `--jobs 2` before going higher: one target with `--jobs 2`, or two with `--jobs 1`, is often the fastest reliable run. `case status` says when this run's cases take longer than their past runs. The machine caps it too: past one FastSim or headless host per core (jobs × host targets), more jobs only slow each case and add second attempts; `case run` warns with the jobs that fit.
