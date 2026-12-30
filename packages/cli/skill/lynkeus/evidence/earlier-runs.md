# Earlier runs, retries, and what a host could not answer

- `why` with `run` (a name under `.lynkeus/runs`, or an `--out` folder) explains that run's last failed case, or with `case` that case's failure there. It reads the run's folder, so it works after the MCP server restarted.
- `why` puts a testID a few letters off the one sought (`the testID may have been renamed`) or a changed text ahead of the app's errors.
- `evidence` keeps a retried case's attempts apart: the retry's frames, contact sheet and film are in `<case>.2/`. `answer.txt` lists every flagged frame of every attempt.
- `a native value the host does not know reaches what the app sends`: a FastSim constant read as `undefined` went out in a request header (`X-BundleVersion: undefined`). A backend that checks it refuses the request; give the constant a device's value in `nativeMocks`.
- A passing case's `new third-party errors` line is noise you accept: list the host in `cases.ignoreErrorHosts`.
- Over MCP, tools take a case step's spelling (`timeoutMs`, `target`), and `case_coverage` takes `json: true` for every list in full.
