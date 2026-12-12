# Paper E2E

End-to-end tests of Paper and Velocity plugins on a **real server** with **real Minecraft protocol clients** (mineflayer bots, no Minecraft account needed). A repository keeps its scenarios in `e2e/`; this package runs them.

| Directory | Purpose |
| --- | --- |
| [`harness/`](harness) | The package `@okocraft/paper-e2e`: the `paper-e2e` CLI (`init`, `run`), server lifecycle, bots, scenario API, evidence-based report |
| [`helper-plugin/`](helper-plugin) | Test-only Paper plugin: console commands (`e2epos`, `e2espawn`, `e2esound`, `e2ecount`, `e2ecancel`, ...) that print structured `E2E <TAG> key=value` lines |
| [`velocity-helper-plugin/`](velocity-helper-plugin) | Test-only Velocity plugin: `e2eplayers`, `e2eservers`, `e2ecommand`, `e2eexec`, `e2elisten` |

How to decide what to test, and the evidence and reporting rules, are in the [OKOCRAFT docs](https://github.com/okocraft/docs): the *Minecraft / Paper End-to-End Testing* guideline and skills. The design notes are in [DESIGN.md](DESIGN.md).

## Safety

Test servers run with `online-mode=false`. The harness refuses to start a Paper server unless `server-ip` is a loopback address, and the proxy is bound to `127.0.0.1`. Never expose such a server, and never install the helper plugins on a production server.

## Use it in a plugin repository

Requirements: Node.js 24+, a Java runtime that the Minecraft version needs (the harness uses `$JAVA_HOME` or `--java`), and the plugin built by its own Gradle build. A repository installs nothing: no `package.json`, no lockfile, no `tsconfig.json`.

```sh
cd <repository>
CLI="npx --package https://github.com/okocraft/public-ops/releases/download/paper-e2e-v<version>/okocraft-paper-e2e-<version>.tgz paper-e2e"
$CLI init                    # once: creates e2e/ (never overwrites)
./gradlew build
$CLI run                     # prepares the servers, runs the scenarios, writes the report
$CLI typecheck               # optional: type-check the scenarios
```

`init` takes `--platform velocity --backend-minecraft <paper version>` for a proxy plugin. The release URL is in the [releases](https://github.com/okocraft/public-ops/releases) (`paper-e2e-v*`). The version the scenarios were written for is `paperE2e` in `e2e/e2e.config.json`: the shared workflow builds the URL from it, Renovate updates it, and `run` warns when the running version differs.

What makes a repository need nothing else:

- Scenario files `import "@okocraft/paper-e2e"`, and the CLI resolves that name to the copy that is running (a Node module hook); `typecheck` generates its tsconfig in `.e2e/` from the packaged `tsconfig.base.json` and uses the TypeScript that ships with the package.
- The package ships `npm-shrinkwrap.json`, so its dependency tree is the same on every `npx` call.
- `.e2e/` (the server, the cache and the report) ignores itself in Git.

`run` does everything: resolves the versions, downloads and caches Paper (SHA-256 verified; the build the project compiles against), installs the helper plugin, ViaVersion/ViaBackwards when the bot library cannot speak the version, the dependencies and your jars, runs each scenario on a fresh server and writes the report. It exits with 1 when a check fails.

### `e2e/e2e.config.json`

Paper plugin:

```json
{
  "paperE2e": "0.2.0",
  "minecraft": { "fromCatalog": "../gradle/libs.versions.toml#paper" },
  "dependencies": ["luckperms"]
}
```

Only the version source is required. The jars default to `../build/libs/*.jar`, and the data that is reset before every scenario defaults to the data folder of each jar (and of LuckPerms) plus, on Paper, `ops.json` and `usercache.json`.

Velocity plugin:

```json
{
  "paperE2e": "0.2.0",
  "platform": "velocity",
  "velocity": { "fromCatalog": "../gradle/libs.versions.toml#velocity" },
  "backend": { "minecraft": "26.3" },
  "dependencies": ["luckperms"]
}
```

| Key | Meaning |
| --- | --- |
| `paperE2e` | the `@okocraft/paper-e2e` version the scenarios were written for (`1.2.3`) |
| `platform` | `paper` (default) or `velocity` |
| `minecraft` | paper: a version (`"26.3"`) or `{ "fromCatalog": "<path>#<key>" }` (`26.3.build.273-stable` gives Minecraft 26.3 and that Paper build) |
| `velocity` | velocity: a version or `{ "fromCatalog": ... }` (the catalog entry is the plain version, such as `4.3.1`) |
| `backend` | velocity: `{ "minecraft": "<Paper version>" }`, the plain Paper servers the players stay on |
| `plugins` | globs of the jars under test, relative to the config file (default `../build/libs/*.jar`; sources, javadoc and test jars are skipped); the build has to have run |
| `dependencies` | `"luckperms"`, or `{ "url", "sha256" }` (the checksum is mandatory) |
| `reset` | paths relative to the server (or proxy) directory that are deleted before every scenario, in addition to the worlds and the defaults above |
| `scenarios` | globs of scenario files (default `*.scenario.ts`) |

Unknown keys are an error. Everything except the jar globs is resolved before anything is downloaded.

### Commands

```
paper-e2e run [--only <id>]... [--parallel <n>] [--control] [--java <path>] [--out <dir>] [--base-port <port>] [--record-packets <re>] [--no-cds] [--refresh]
paper-e2e init [--dir e2e] [--platform paper|velocity] [--minecraft <v>] [--backend-minecraft <v>] [--plugin-name <name>]
```

- `--only <id>` re-runs just that scenario after a fix.
- `--parallel <n>` runs n scenarios at once, each on its own copy of the server and its own ports; use at most one worker per CPU core (a Paper server takes 1 GB, a proxy scenario starts one Paper per backend).
- `--control` installs **without** the plugin under test. Its checks are expected to FAIL; that is the evidence that they can. The report says so at the top. Run it once per new scenario (see the guideline).
- The report (`.e2e/report/report.md`, `results.json`, one console log per scenario and server) records the commit, the Paper/Velocity builds, the Java version, the client protocol and the SHA-256 of every installed jar.
- Behind an HTTP proxy set `NODE_USE_ENV_PROXY=1`.

## Writing scenarios

```ts
import { defineScenario } from "@okocraft/paper-e2e";

export default defineScenario({
  id: "BT-001",                          // the operation in TESTING.md
  title: "Sneak + right-click hugs a cow",
  covers: ["CB-001"],                    // behaviors/viewpoints it proves
  bots: [{ username: "Alice", recordPackets: /world_particles|sound_effect/ }],
  async run(env, recorder) {
    await env.teleport("Alice", 0, -60, 0);
    // act, then observe through what the bot received or what the server reports
    recorder.check("BT-001:hug", "Alice gets the message", ok, "evidence: the observed values", ["CB-001"]);
  },
});
```

A proxy scenario uses `defineProxyScenario` with `backends: ["hub", "game"]` (the first one is where players join), `files` (written under the proxy directory) and `setupCommands`; `env` is a `ProxyEnv`.

What is available, by what you want to observe:

| You want to see | Use |
| --- | --- |
| What a player receives | `bot.messages`, `bot.sounds`, `bot.particles`, `bot.packets` (with `recordPackets`) |
| Which sound is which | `await env.learnSound("Alice", "minecraft:entity.cat.purr")` returns the id the client gets; compare `bot.sounds[i].id` |
| A player act | `bot.chat("/cmd")`, `bot.useEntity(id, { sneaking: true })`, `bot.dig(x, y, z)` (real `BlockBreakEvent`) |
| The world | `env.setBlock`, `env.fill`, `env.count("oak_leaves", from, to)`, `env.teleport`, `env.helper("e2espawn cow Bessie 0 -60 2")` |
| Another plugin reacting | `env.helper("e2elisten <event class>")` (logs), `e2ecancel <event class>` (cancels it first) |
| Permissions | `dependencies: ["luckperms"]`, `env.permission(player, node, "true" \| "false" \| "unset")` (Paper) or `lpv ...` on the proxy console |
| Proxy state | `env.players()`, `env.serverOf(name)`, `env.waitForCommand(name)`, `env.execute(player, command)`, `env.backend(name)` |
| A refused login | `await env.tryJoin("Bob")` returns `{ joined: false, reason }` |
| Waiting | `env.waitUntil(async () => ...)`, `server.runUntil(command, /pattern/)`, `bot.waitFor(...)`; fixed sleeps only for "must not happen" windows, and then with a control |

Things learned the hard way (they cost an hour each):

- A plain `/playsound` is sent by name; plugins send a registry id. `learnSound` plays the sound the way plugins do and gives you the id.
- The console `setblock`/`fill` commands fire no player events. Break blocks with `bot.dig` (creative mode, next to the block).
- Velocity limits logins to one per address per 3 seconds; the test proxy disables it, or the second bot never connects.
- A proxy plugin may register its commands some time after start (VelocityCommandAliases waits 10 seconds): `env.waitForCommand` instead of a sleep.
- On Velocity, LuckPerms' command is `lpv`.
- Paper's nether has no negative heights: build above a platform (`y = 64`).
- Vanilla keeps changing the world (random ticks: leaf decay, growth), and fires the same events as a plugin would. Run the control run (`--control`) for every new scenario: the first version of the FastLeafDecay "an event cancelled by another plugin keeps the leaves" scenario passed without the plugin, because vanilla decay fires the same event. Turning `random_tick_speed` off (per dimension: `env.inWorld(world, "gamerule random_tick_speed 0")`) leaves only the plugin as the cause.
- The plugin jar of a repository built with gradle-plugins v2 is the shadow jar, which `./gradlew build` produces (the plain `jar` task is disabled): after `./gradlew jar`, the old jar in `build/libs` is tested without any error. The report lists the SHA-256 of every installed jar; compare it when a result is surprising.
- A proxy's own fallback hides a plugin's fallback: Velocity sends a kicked player to the first server of its `try` list by itself, so a "kicked players land on the fallback server" check passes without the plugin unless the fallback is a third server (`backends: ["hub", "game", "safe"]`). The control run (`--control`) showed it.
- Tab completion is not covered: the bot's `tab_complete` request got no answer from the proxy (or from the backend) in the pilots, so a completion check has to stay manual (`UNVERIFIED`) until that is understood.

## Speed

A scenario's time is mostly fixed: Paper starts in about 10 s with the class-data-sharing archive (`<e2e dir>/.e2e/server/.e2e/app.jsa`, created on the first run; delete it after changing Java or Paper), Velocity in under a second, and bots need 5-9 s to join. `--parallel` and waiting for conditions instead of time are the two levers.

## Developing the harness

```sh
cd paper-e2e/harness
pnpm install
pnpm run check            # oxfmt, oxlint, tsc, node --test
pnpm run build:helpers    # builds both helper plugins with Gradle into helpers/
pnpm run build            # dist/ (the package ships compiled JS: Node does not strip types in node_modules)
pnpm run pack             # the release tarball (what the release workflow attaches)
```

To try local changes in a repository, run `pnpm run pack` and then `npx --package <path to>/okocraft-paper-e2e-<version>.tgz paper-e2e run`.
