# case impact: the cases a change reaches

After changing the app's code, or to review a branch:

```sh
npx lynkeus case impact --base main                     # cases the diff reaches, and reached screens no case covers
npx lynkeus case run $(npx lynkeus case impact --base main --files)
```

It crosses the screens the diff touches or imports with the screens each case covers (`case run` keeps those in `.lynkeus/seen`). A case with no record there (never passed here, or a fresh checkout) is listed whenever any screen is reached; cache the folder in CI. A string-table change reaches only cases naming the old or new text (or the testID beside the key), not every case on its screens, and the screens counted are where those cases check the text; a change of only testIDs or accessibility labels reaches only the cases naming them. Run what it lists, fix what broke, and write a case for each reached screen no case covers (`case new`).

A base git cannot diff against (unknown ref, shallow checkout) is an error, never "nothing changed": fetch it (`git fetch --unshallow`) or pass the right `--base`.

The Lynkeus setup itself (the agent's mount, `lynkeus.headless.tsx`, the configuration) is what every case runs with: while it is uncommitted, or missing from the base, a diff against that base reaches every case, and the answer says so (`… changed, which the cases run with (it is not committed …)`). Commit the setup first, on its own branch or the base's, or pass as `--base` a commit that holds it; then only what the change reaches is listed.
