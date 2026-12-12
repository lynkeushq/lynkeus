# Frames two runs can be compared by

```sh
npx lynkeus case run --out run-a --screenshots --frames png --settle 700 --still 300
```

Over MCP: `case_run` with `out`, `screenshots: true`, `frames: "png"`, `settle: 700`, `still: 300` (the CLI cannot run beside a `lynkeus mcp` server, which holds the driver port).

`--settle` waits for the app to stop committing before a frame; `--still` takes it again until two in a row match (a native transition the agent cannot see). A Simulator still differs in animations, blur and system banners; pixel-stable frames need FastSim.

Frames are the slow part on a Simulator (not in `phases`): under half a second a step plain, about 1.5 s with `settle: 700, still: 300`, around 5 s on a screen that never stands still. `frames_on_change: true` skips the frame of a step that only looks. While fixing or repeating runs use headless or FastSim, and keep the Simulator for the final check.

A screen with something that moves on its own (a ticking balance, a pulsing badge) makes every FastSim step a "frame of a moving screen": list those elements in `cases.stillIgnore` (`["#balance-ticker"]`, `#testId` or text) and stillness is judged without them. The warning names what moved and the entry to add, and which `stillIgnore` entries matched: add what it names, not a guess.
