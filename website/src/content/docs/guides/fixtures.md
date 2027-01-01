---
title: Fixtures
description: Prepare backend data for a case and assert on it afterward, through a command of your own that speaks JSON lines.
---

A test of a real app needs data: a user that exists, an order in a known state, a balance to check afterward. **Fixtures** are how a case prepares the backend and reads it back.

Lynkeus knows nothing about your backend. You declare one long-lived command, Lynkeus sends it one line of JSON per step, and it answers with one line of JSON. That command can be anything that reads a line and writes a line: a Node script, a Rails runner, a container.

## Before you start

- You have a case that runs. See [Writing cases](/guides/writing-cases/).
- You have a way to change your backend from a script: an admin API, a database seed, an internal command.

## Step 1: Start from the generated server

```bash
npx lynkeus case init
```

This writes `cases/fixtures.mjs` and adds the `cases` block to `lynkeus.config.json`:

```json title="lynkeus.config.json"
{
  "cases": {
    "dir": "cases",
    "flows": "flows",
    "fixtures": { "command": "node cases/fixtures.mjs" },
    "inspect": "inspect",
    "refs": { "user": "user_id" },
    "macros": {}
  }
}
```

`cases.fixtures.command` is the command Lynkeus starts. It is started once per run and kept open.

## Step 2: Write your fixtures

The generated server keeps users in memory. Replace the bodies with calls to your backend.

```js title="cases/fixtures.mjs"
#!/usr/bin/env node
import readline from 'node:readline';

const users = new Map();

const fixtures = {
  async create_user({ name = 'Test user' }) {
    const user = { user_id: `u_${users.size + 1}`, name, points: 0 };
    users.set(user.user_id, user);
    return user;
  },
  async give_points({ user_id, points }) {
    const user = users.get(user_id);
    if (!user) throw new Error(`no user ${user_id}`);
    user.points += Number(points);
    return { user_id, points: user.points };
  },
  // What `assert` reads.
  async inspect({ user_id }) {
    return users.get(user_id) ?? {};
  },
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { command, params } = JSON.parse(line);
  if (command === 'lynkeus.describe') {
    console.log(JSON.stringify({ commands: Object.keys(fixtures) }));
    continue;
  }
  try {
    const fixture = fixtures[command];
    if (!fixture) throw new Error(`no fixture ${command}`);
    console.log(JSON.stringify({ ok: true, ...(await fixture(params ?? {})) }));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error.message }));
  }
}
```

Each key of `fixtures` becomes a step name you can use in a case.

## Step 3: Use fixtures in a case

Any step whose name is not `app.…`, `assert`, `exec` or a macro is a fixture.

```md title="cases/points.md"
---
id: points
title: "A user who was given points sees them on the first screen"
---
setup:
  - create_user: { as: u, name: "Ana" }

steps:
  - app.see: { text: "Hello" }
  - give_points: { user: u, points: 25 }
  - app.see: { text: "25 points", timeoutMs: 10000 }
  - assert: { user: u, path: points, equals: 25 }

expected: |
  The points on screen and the points the backend holds are both 25.
```

Three things happen here.

`as: u` keeps the answer of `create_user` under the alias `u`. Later steps read from it with `{{u.user_id}}`.

`user: u` points at that alias. The `refs` key in the configuration says how: with `"refs": { "user": "user_id" }`, the parameter `user: u` reaches the fixture as `user_id`, taken from what `as: u` kept.

A step that names no user also gets one: the `user_id` of the latest answer that had one, even when the fixture has nothing to do with users. Such a value is listed in the request's `implied` (`"implied": ["user_id"]`), so your server can tell it apart from one the step named, and ignore it where it would pick the wrong record. A fixture that looks things up by another key, such as a code sent to a phone number, is one of those. To send no user at all from a step, write `user: false`:

```yaml
- otp: { action: read, phone: "+15550100", user: false }
```

Without `refs` in the configuration, nothing is added: each fixture gets only what its step names, and `{{u.user_id}}` passes a value explicitly.

`assert` reads the backend and checks one value. It is explained below.

## Step 4: Check before you run

```bash
npx lynkeus case run cases/points.md --dry-run
```

You should see the case reported as passed, with a count of its steps. A dry run parses the file and checks that every `app.` step names a real command or macro. It does not start the fixtures command, so fixture names are checked only by a real run:

```bash
npx lynkeus case run cases/points.md
```

## Assert on the backend

`assert` calls the fixture named by `cases.inspect` (`inspect` by default) and checks one path of its answer.

```yaml
- assert: { user: u, path: points, equals: 25 }
- assert: { user: u, path: orders.0.status, equals: "paid" }
- assert: { user: u, path: orders.*.status, includes: "paid" }
```

`path` is dotted. A number indexes a list, and `.*.` collects a field from every element of a list.

| Matcher | Passes when |
|---|---|
| `equals` | The value equals this. Numbers are compared as numbers. |
| `includes` | The text contains this, or some element of the list does. |
| `gte`, `lte` | The number is at least, or at most, this. |
| `near` | The number is within 0.01 of this. |
| `matches` | The text matches this regular expression. |
| `present: true` | The value exists. |
| `absent: true` | The value does not exist. |

A failed assert reports what it found, for example `points is 0`.

The other parameters of `assert`, such as `user: u`, are sent to the `inspect` fixture, together with a `section` parameter that holds the first segment of `path`. A server that builds its answer part by part can use `section` to compute only that part.

## Run a shell command

`exec` runs a shell command from the folder of the configuration file. With `as`, it keeps the JSON object the command prints.

```yaml
- exec: { run: "bin/seed-catalog --json", as: catalog }
- app.see: { text: "{{catalog.first_product}}" }
```

## How it works: the protocol

Lynkeus starts your command once and writes one JSON line per step to its stdin. Your command writes one JSON line per step to its stdout.

```json
{"command": "create_user", "params": {"name": "Ana"}, "env": {"NAME": "Ana"}}
```

```json
{"ok": true, "user_id": "u_1", "name": "Ana"}
```

- `command` is the step's name.
- `params` is the step's value as written, after `as` is removed and `refs` are resolved.
- `implied` lists the params Lynkeus added that the step did not name: the latest user, by `refs`. It is left out when there are none.
- `env` is the same parameters flattened to upper-case strings, for a server that hands them to a script as environment variables. `userId` becomes `USER_ID`.
- `case` is the id of the case the step belongs to. A run keeps one connection from case to case, so a server that counts or seeds from what it was asked before can start over when `case` changes; the case then gets the same values whether it runs alone or after others.
- The answer is any JSON object. On failure, answer `"ok": false` and an `error`; the step fails with that message.

Only lines that start with `{` are read as answers, so your command may log other text to stdout. What it writes to stderr is quoted if the command ends unexpectedly.

### The describe handshake

Before the first case, Lynkeus asks your server what it answers:

```json
{"command": "lynkeus.describe", "params": {}, "env": {}}
```

A server that replies `{"commands": ["create_user", "give_points", "inspect"]}` gets every case checked against that list. A case that names a fixture missing from it is refused before anything runs:

```text
points: no fixture give_point
the fixtures command answers: create_user, give_points, inspect
```

This matters because the alternative is a case that fails halfway, with the backend already changed. A server that replies `"ok": false` is not checked.

A server that is running but cannot serve, because its database is down for example, can add `"down": "<why>"` to its reply. No case starts, and the run says `the fixtures server cannot serve: <why>`.

### Describe what each fixture does

`commands` can list descriptions instead of bare names, or mix the two. A description says what a fixture makes or reads, so that whoever writes a case, a person or a model, can pick a setup without reading your server's code:

```json
{
  "protocol": 1,
  "commands": [
    {
      "name": "create_user",
      "summary": "A user who has finished onboarding",
      "params": { "name": { "type": "string", "default": "Test user" } },
      "example": { "name": "Ana" },
      "answers": ["user_id"]
    },
    { "name": "inspect", "summary": "What the backend holds for a user", "changes": false },
    "give_points"
  ]
}
```

| Field | Meaning |
|---|---|
| `name` | The step name. |
| `summary` | What it makes or reads, in a line. |
| `params` | Each parameter: `type`, `summary`, `values` (when there are few), `default`, `required`. |
| `example` | The params of one call that works, as a case would write them. |
| `answers` | What its answer carries that a later step reads, such as `user_id`. |
| `changes` | `false` for a fixture that only reads. |
| `produces` | The backend states it leaves behind, in the words a screen or a request would use: `["loan history", "expired membership"]`. |

If you would rather keep `commands` a plain list of names, which every Lynkeus version reads, describe the commands in a `catalog` beside it. Each entry is merged into the command of the same name, and a param can be just a sentence:

```json
{
  "commands": ["create_user", "set_subscription", "inspect"],
  "catalog": [
    {
      "name": "set_subscription",
      "summary": "Puts the user's subscription in a state",
      "params": { "user": "the user it applies to", "state": "active, expired or grace" },
      "produces": ["expired subscription", "subscription in grace"],
      "example": { "state": "expired" }
    }
  ]
}
```

Describe every command, not just a few. An agent that writes cases for you sees only what the server tells it: with fifty bare names it cannot tell which one builds the state a screen needs, so it guesses or gives up on fixtures. With a summary and `produces`, `lynkeus case coverage` can point at a fixture when a screen sits behind a backend state (it matches the words of the screen, the files it imports and the request that came back empty), and `lynkeus case new` lists the likely ones with what they do. Those are suggestions; whoever writes the case decides.

`protocol` is the version of the fixtures protocol the server speaks, `1` today. A server that leaves it out is taken to speak this one.

Two commands read the description:

```bash
npx lynkeus fixtures describe   # every fixture, with its summary and parameters
npx lynkeus fixtures describe --search loan   # only the fixtures whose name, summary, params or produces mention it
npx lynkeus fixtures check      # whether the server keeps the protocol
```

`fixtures describe` keeps the answer under `.lynkeus` and shows it for a day without starting the server again; `--fresh` asks again. `fixtures check` fails when the reply has no list of commands, names a command twice, speaks a newer protocol version than this Lynkeus knows, or says it is `down`. Neither changes anything in the backend. `lynkeus case new` uses the same description to offer a new case the setups it can choose from.

### Configuration

```json
"fixtures": { "command": "node cases/fixtures.mjs", "cwd": ".", "timeoutMs": 120000 }
```

| Key | Default | Meaning |
|---|---|---|
| `command` | none | The command to start, run through a shell. |
| `cwd` | `.` | Where to start it, relative to the configuration file. |
| `env` | none | Extra environment variables for the command. |
| `timeoutMs` | `120000` | How long to wait for one answer. |

## Use a server that is already running

`cases.fixtures` is always a command: Lynkeus does not dial a socket or a URL itself. When your fixtures live in a process that is already up (a warm daemon that keeps a database connection, an admin service on a port), the command is a small bridge: it reads each line Lynkeus writes, passes it to the server, and writes the server's answer back as one line. The server keeps its warm state; only the bridge starts with each run.

```js title="cases/fixtures.mjs"
#!/usr/bin/env node
// Forwards each step to a fixtures server listening on a Unix socket.
import net from 'node:net';
import readline from 'node:readline';

const SOCKET = process.env.FIXTURES_SOCKET ?? '/tmp/fixtures.sock';

const ask = (line) =>
  new Promise((resolve, reject) => {
    const socket = net.createConnection(SOCKET);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${line}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end >= 0) {
        socket.destroy();
        resolve(buffer.slice(0, end));
      }
    });
    socket.on('error', reject);
  });

for await (const line of readline.createInterface({ input: process.stdin })) {
  const answer = await ask(line).catch((error) => JSON.stringify({ ok: false, error: `fixtures server: ${error.message}` }));
  process.stdout.write(`${answer}\n`);
}
```

For a server on HTTP, post each line instead (`fetch(url, { method: 'POST', body: line })`) and write the response body back. Keep in mind:

- The server gets Lynkeus's own `lynkeus.describe` too (see [the describe handshake](#the-describe-handshake)); one that does not know it can answer `{"commands": []}`.
- With `--jobs`, each job starts the command once, so the server gets that many connections at a time.
- A server that is down makes every step fail with the bridge's error. Say so in the answer (`fixtures server: connect ENOENT /tmp/fixtures.sock`), so a failure reads as the server being down, not as the case.

## Make setups ahead of time

In a large suite, setup can take longer than the steps. `case run --ahead <n>` makes up to n setups ahead of their cases while other cases run, and only while enough of the CPU is idle (`--idle`, a share from 0 to 1, default `0.25`).

```bash
npx lynkeus case run --ahead 4
```

Only a setup made entirely of fixtures can be made ahead. A setup that contains an `app.` step, a macro, `exec`, `assert` or an `on:` block runs with its case as usual.

A runner that starts `case run` once per case can use `case prepare` instead: start it first with the same cases in the order they will run, leave it running, and pass `--prepared <dir>` to each `case run`. Before it starts, it sends your server `{"command": "lynkeus.ahead"}`, so the server may give that connection a lower priority. A server that does not know the command can answer anything.

## Common problems

**`create_user is not a step Lynkeus has, and the project declares no fixtures (cases.fixtures in lynkeus.config.json)`.** The configuration has no `cases.fixtures`, or Lynkeus is reading another configuration file. Check the folder you run from and `LYNKEUS_CONFIG`.

**`create_user: the fixtures command did not answer within 120000 ms`.** Your command received the line and wrote nothing back. Every line in needs exactly one line out, including on errors.

Lynkeus does not always wait that long. With several jobs, a request that has waited 30 seconds or more while five others like it, sent later, were answered on other connections is taken as hung: its step fails, saying so, and the other cases go on. And after one request runs out of time with no answer on any connection since, Lynkeus asks `lynkeus.describe` before sending the next one. If that gets no answer either, the step fails with `when asked lynkeus.describe first`: the server as a whole has stopped answering, so look at it rather than at the case.

**`create_user: the fixtures command ended: …`.** The command exited. The text after the colon is the end of its stderr.

The two say different things: a timeout is a server still working (slow, or stuck), an end is a server gone. A server that answers `"ok": false` answered, so it is neither. When that answer gives no reason (no `error`, or one that ends at a colon, as a daemon's `no output from create_user: ` when its command died before it printed, which happens on a machine under load), Lynkeus asks once more and warns, saying whether the second answer came back.

**`no alias 'u'`.** A step uses `user: u` or `{{u.…}}` before any step kept an answer with `as: u`.

**`alias 'u' has no user_id`.** `refs` maps `user` to `user_id`, and the fixture that created `u` did not return that field.

## Next steps

- [Writing cases](/guides/writing-cases/): macros, interruptions and running a suite.
- [Backend traces](/guides/backend-traces/): see what the backend did for each step.
- [Configuration reference](/reference/configuration/): every key under `cases`.
