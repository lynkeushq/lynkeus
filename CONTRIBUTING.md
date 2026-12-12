# Contributing

Lynkeus is published for anyone to use under the [MIT license](LICENSE), but the repository does not take contributions. Issues are disabled and pull requests are closed automatically. If you need a change, fork the repository.

## Development

The repository is a pnpm workspace:

- `packages/protocol`, `packages/client`, `packages/agent`, `packages/headless` and `packages/cli`: the published packages.
- `example/`: a React Native app that mounts the agent from source.
- `website/`: the documentation site.

Use the Node version in [`.nvmrc`](.nvmrc) and the pnpm version `packageManager` names in `package.json`
(Node 26 ships without corepack: `npm install -g pnpm@<that version>`, or `mise use pnpm@<that version>`), then:

```sh
pnpm install       # install every workspace
pnpm lint          # Biome
pnpm typecheck     # builds the packages, then type-checks each one
pnpm test          # builds the packages, then runs each one's tests
pnpm build         # builds every package
```

The example app picks up JavaScript changes through Metro. Native changes in `packages/agent/ios` or `packages/agent/android` need a rebuild: `pnpm example ios` or `pnpm example android`.

The CLI's tests never meet a real Lynkeus run on the same machine: the test script loads `src/__tests__/isolate.ts` first. It moves port claims to a folder of the test run's own (`LYNKEUS_LOCK_DIR`), picks free ports far from the real ones (`LYNKEUS_PICK_PORTS_FROM`), fails a test that listens on 8123, 8765 or 8081, and points `XDG_CONFIG_HOME` at an empty folder so no test signs in to lynkeus.io as you. Load it too when you run one file:

```sh
cd packages/cli && node --import tsx --import ./src/__tests__/isolate.ts --test src/__tests__/jobs.test.ts
```

`docs/COMMANDS.md` is generated from the CLI: run `pnpm --filter lynkeus docs` after changing a command.

`pnpm test` includes the gate that keeps React Native's behavior as it is on main: goldens made by running main's
CLI, a per-step cost budget and the runtime boundary check. A difference fails until it is named in
`packages/cli/src/__tests__/goldens/rn/allowed.json`; [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ("Runtimes") says
when that is legitimate and how to regenerate the goldens.

A release has to be a week old before an install takes it (`minimumReleaseAge` in `pnpm-workspace.yaml`); Dependabot proposes
updates weekly with the same cooldown.
