# on: blocks: steps only one kind of target needs

```yaml
  - on: device        # or headless (Node), fastsim, host (either), ios, android, has:<command>, !device …
    do:
      - app.press: "#close-native-sheet"
```

- `ios` and `android` are devices only (Simulator, emulator, phone), as in `targets:`; `fastsim:ios`, `headless:android` name a host; `platform:ios` is anywhere the app reports ios. An `exec: xcrun simctl …` goes under `on: ios`, never `platform:ios`. A run on FastSim or headless names a device condition that held on no target, with the cases it skipped.
- A block may hold blocks: an inner step runs where every condition around it holds.
- `--dry-run` refuses an unknown condition and a broken block, in macros too.
