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
- The package ships `npm-shrinkwrap.json` (generated at pack time from the pins in `harness/shrinkwrap/`), so its dependency tree is the same on every `npx` call.
- `.e2e/` (the server, the cache and the report) ignores itself in Git.

`run` does everything: resolves the versions, downloads and caches Paper (SHA-256 verified; the build the project compiles against), installs the helper plugin, ViaVersion/ViaBackwards when the bot library cannot speak the version, the dependencies and your jars, runs each scenario on a fresh server and writes the report. It exits with 1 when a check fails or is `UNVERIFIED` (nobody saw it: decide it). A scenario with `skip` is the one sanctioned way to park an undecided behavior (see "Undecided behavior").

### `e2e/e2e.config.json`

Paper plugin:

```json
{
  "paperE2e": "0.3.0",
  "minecraft": { "fromCatalog": "../gradle/libs.versions.toml#paper" },
  "dependencies": ["luckperms"]
}
```

Only the version source is required. The jars default to `../build/libs/*.jar`, and the data that is reset before every scenario defaults to the data folder of each jar (and of LuckPerms) plus, on Paper, `ops.json` and `usercache.json`.

Velocity plugin:

```json
{
  "paperE2e": "0.3.0",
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
paper-e2e run [--only <id>]... [--include-skipped] [--parallel <n>] [--control] [--java <path>] [--out <dir>] [--base-port <port>] [--record-packets <re>] [--no-cds] [--refresh]
paper-e2e check [--fix]
paper-e2e typecheck
paper-e2e init [--dir e2e] [--platform paper|velocity] [--minecraft <v>] [--backend-minecraft <v>] [--plugin-name <name>]
```

- `init` can be run from the repository root or from inside `e2e/`: it walks up to the folder with `gradle/libs.versions.toml` (then `settings.gradle[.kts]`, then `.git`) and writes `e2e/` there. A catalog without a `paper` entry in `[versions]` is an error that names the file it read; pass `--minecraft <version>` then.
- `--only <id>` re-runs just that scenario after a fix. It also runs a skipped scenario (see "Undecided behavior"); `--include-skipped` runs all skipped scenarios. Their results are reported but never count: the report says "skipped scenario, not counted" and they cannot change the exit code.
- `--parallel <n>` runs n scenarios at once, each on its own copy of the server and its own ports; use at most one worker per CPU core (a Paper server takes 1 GB, a proxy scenario starts one Paper per backend).
- Every scenario gets free ports from the operating system, so runs of several repositories (or several worktrees) on one machine never clash. `--base-port <port>` fixes the port of the first server instead (worker `n` uses `port + n`; a proxy worker uses `port + 10 * n`).
- `--control` installs **without** the plugin under test. Its checks are expected to FAIL; that is the evidence that they can. The report says so at the top. The exit code is 0 only when every scenario has a check that FAILED (a scenario that passes without the plugin proves nothing). A scenario that crashed (threw: its result is `<id>:crash`) does not count as one that failed a check, locally and in CI alike, and the message says so: make the scenario run without the plugin, so that its checks fail instead of the scenario aborting. A control run only needs one failing check per scenario, so a scenario ends at its first failing check (a `checkAbsent` whose control has already passed is judged at once), which skips the timeouts of the checks after it; its report lists only the checks up to that point. The shared workflow runs it after the normal run, and reuses a passed control run while the scenarios and what they run on are unchanged (the result does not depend on the plugin).
- A run of all scenarios first deletes the old `logs/*.log` of its report directory (only those files), so it never holds the logs of a removed or renamed scenario; a run with `--only` keeps the logs of the scenarios it does not run. Use a different `--out` for a control run next to a normal one (the shared workflow does).
- The report (`.e2e/report/report.md`, `results.json`, one console log per scenario and server) records the commit, the Paper/Velocity builds, the Java version, the client protocol and the SHA-256 of every installed jar.
- Behind an HTTP proxy set `NODE_USE_ENV_PROXY=1`.

## Writing scenarios

One file per plan item of `TESTING.md`, named after it (`bt-003.scenario.ts` for `### BT-003: ...`). `paper-e2e check` enforces the structure below; the guideline lists what it cannot.

```ts
import { scenario } from "@okocraft/paper-e2e";

const PURR = "minecraft:entity.cat.purr";
/** The per-player hug cooldown (CB-004), plus a margin. */
const HUG_COOLDOWN_MS = 1_200;

export default scenario({
  id: "BT-003",                          // the plan item; the file is bt-003.scenario.ts
  title: "/hug hugs another player, and /hug on oneself gives the self-hug message",
  bots: [{ username: "Alice", recordPackets: /world_particles|sound_effect/ }, "Bob"],
  setupCommands: ["difficulty peaceful"],
  async run(env, t) {
    const [alice, bob] = [env.bot("Alice"), env.bot("Bob")];
    const purr = await env.learnSound("Alice", PURR);
    await env.gather("Alice", "Bob");

    await t.step("Alice runs /hug Bob", async () => {
      // act: clear what the bots received, do it, wait for the effect, wait until the game is quiet
      await env.act(() => alice.chat("/hug Bob"), { until: () => bob.messages.length > 0 });
      const [a, b] = [alice.received(), bob.received()];
      t.check({
        key: "player",                    // the report id is BT-003:player
        title: "Alice and Bob get the player-to-player feedback",
        observed: { alice: a, bob: b },   // raw values; they become the evidence
        expect: {                         // what a pass shows, one named condition each
          "Alice is told she hugged Bob": a.messages.some((m) => m.includes("Hugged Bob!")),
          "both hear one purr": a.sounds(purr) === 1 && b.sounds(purr) === 1,
        },
      });
    });

    await t.pause(HUG_COOLDOWN_MS, "let Alice's hug cooldown expire");
    // ...
  },
});
```

- **`t.check`** passes when every `expect` entry is true; a failure lists the entries that were not met. The `covers` of a check default to the `Covers:` of the plan item.
- **`t.step`** names the action. The title is the "Executed" column of the checks made inside it.
- **Waiting.** `env.act` (clear, act, wait for `until`, settle) and `env.settle` collect what the game sends; `env.waitUntil` waits for what must happen. `t.pause(ms, reason)` is the one deliberate wait: a cooldown, or the window of a "must not happen" check (pair those with a positive control). Importing `sleep` is a lint error.
- **Every scenario gets a `<id>:server-errors` check**: no `ERROR`/`FATAL` from the start of the server log, so errors of the plugin's `onEnable` count, to the end of the scenario (the proxy and all backends on Velocity; a few known harmless lines are filtered). Errors a scenario causes on purpose go in `expectedErrors: [{ pattern, because }]`.
- **`t.checkAbsent`** is the one way to check that something did *not* happen. It names a `control` (the `key` of a check of this scenario that shows the observation works; a scenario that has no way to show it needs one added), a `window` (`{ ms, reason }`: the harness waits, you do not), what to `observe` after the window and what to `expect` of it. When the control did not pass, the result is `UNVERIFIED`, not `PASS`.
- `setup(env)` (optional) arranges after the bots joined; a throw there aborts the scenario.
- **`setupCommands` are checked**: a command the console rejects (`Unknown or incomplete command`, `Incorrect argument`, a usage error `<--[HERE]`; a gamerule that was renamed in this version) fails the scenario with the command and the server's answer, instead of running on in a state it did not ask for. Gamerule names are snake_case and version-specific.
- `env.act` clears the buffers of **all** bots, not only the acting one, so read what another bot received before the next `act`; `env.say` and `env.sayUntil` clear only the bot that speaks. `t.check` renders `observed` at once; `t.checkAbsent` renders what `observe` returned when the scenario ends, so `observe` must return plain copies (counts, `[...bot.messages]`, `bot.received().messages`), not a live view such as `bot.messages` or the `received()` object.
- Keep the plugin's own commands out of `setupCommands`: under `--control` the plugin is not installed, so they are rejected as unknown and the scenario crashes (a crash is not a failed check).

### Undecided behavior: write the expected behavior and skip it

When the plugin does something and nobody has decided yet whether that is a bug, do not weaken the scenario to match it and do not leave it failing. Write the scenario with the behavior you consider **correct** and add `skip` with the question for the owner:

```ts
export default scenario({
  id: "BT-007",
  title: "A second /hug within the cooldown is refused",
  skip: "Owner: /hug during the cooldown still hugs (no refusal). Bug, or intended?",
  async run(env, t) { /* ... the correct behavior ... */ },
});
```

- `skip` is a non-empty string literal (the lint rule `skip-reason` enforces it); `proxyScenario` takes it too.
- A skipped scenario is not run (no server starts for it) and does not fail the run. It is not PASS, FAIL or UNVERIFIED: the console summary and the report count it as `SKIPPED`, and the report lists it with its reason in a "Skipped (undecided)" section at the top (`results.json` has a `SKIPPED` result `<id>:skipped` with `skipReason`).
- `paper-e2e check` still type-checks and lints it, and the plan item it belongs to stays covered, so the plan check passes.
- `run --control` ignores skipped scenarios in its every-scenario-must-fail gate.
- To investigate, `run --only <id>` or `run --include-skipped` runs it. The results are reported with their real status and marked "skipped scenario, not counted"; they never affect the exit code.
- The owner decides, and the skip goes away: remove `skip` (the plugin is fixed, or the scenario is right), change the expectation to the accepted behavior (then remove `skip`), or delete the scenario and its plan item. A skip is not a place to park a flaky or broken scenario: those stay failing.

A proxy scenario uses `proxyScenario` with `backends: ["hub", "game"]` (the first one is where players join), `files` (written under the proxy directory) and `setupCommands`; `env` is a `ProxyEnv`.

### Static checks: `paper-e2e check`

Runs, always all four: the formatter (`oxfmt`, config shipped in the package), the linter (`oxlint` with the shipped config and the scenario rules), the type check, and the plan check (every `BT`/`OP` item of `TESTING.md`, or the prefixes of `automate`, has exactly one scenario). `--fix` formats and fixes. The scenario rules:

| Rule | Catches |
| --- | --- |
| `scenario-id` | an `id` that is not a plan item, or a file not named after it |
| `skip-reason` | a `skip` that is not a non-empty string literal |
| `scenario-export` | a file that does not `export default scenario({ ... })` |
| `absent-control` | a `checkAbsent` whose `control` is not a check of the file, or without `window: { ms, reason }` |
| `named-duration` | a number in `t.pause`, `waitUntil`/`waitFor` timeouts, `ms` or `timeoutMs`: name the constant |
| `no-try-catch` | any `try` statement in a scenario file (`try/catch`, and `try/finally` cleanup: the harness stops servers and bots itself) |
| `no-sleep` | `sleep` / `setTimeout` (use `act`, `settle`, `waitUntil`, `t.pause`) |
| `await-harness` | a harness call that returns a promise and is not awaited (`step`, `act`, `settle`, `waitUntil`, `say`, `teleport`, `give`, `hold`, `forceload`, `setWorldBorder`, `worldBorderSize`, `listen`, `matches`, `waitForPlayerAt`, `waitForBlock`, `lookAt`, `lookUp`, `fill`, ...; the generic names such as `give`, `hold`, `listen`, `matches` and `fill` count only on `env`, `env.bot(...)` or a bot-like variable) |
| `check-shape` | non-literal or non-kebab `key`/`title`, a key that repeats the id or another key, an `expect` that is not named conditions, a `covers` entry that is not in the plan |
| `no-manual-error-scan` | `.errors(...)` in a scenario: the implicit check does it |
| `no-json-evidence` | `JSON.stringify` for evidence: put the values in `observed` |

Plan format: `### <ID>: <title>` headings and a `Covers:` line (`**Covers:** CB-001, DP-002`, or a list below it). The plan is `../TESTING.md` unless `plan` in `e2e.config.json` says otherwise.

What is available, by what you want to observe:

| You want to see | Use |
| --- | --- |
| What a player receives | `bot.received()` (`messages`, `particles(type)`, `sounds(id)`, `packets(name)`; it serializes into evidence), or the raw `bot.messages`, `bot.sounds`, `bot.particles`, `bot.packets` (with `recordPackets`) |
| Which sound is which | `await env.learnSound("Alice", "minecraft:entity.cat.purr")` returns the id the client gets; compare `bot.sounds[i].id` |
| A player act | `bot.chat("/cmd")`, `bot.useEntity(id, { sneaking: true })`, `bot.dig(x, y, z)` (real `BlockBreakEvent`; waits for the break), `bot.leftClickBlock(x, y, z)` (the break packet, no waiting: in creative mode it breaks at once), `bot.rightClickBlock(x, y, z, { face })` (place the held block against a face, use the held item on it, open it; clicking an air position sends the same packet), `bot.useHeldItem()` (right-click in the air), `await bot.lookAt(x, y, z)` / `await bot.lookUp()` (the server reads the rotation from the next `use_item` or `look` packet, not from a block click, swing or break), `bot.swingArm()`, `await bot.hold("stone")` |
| Items | `await env.give("Alice", "stone", 5)` (waits until it is in the inventory; `{ replace: true }` empties the inventory first), `await env.hold("Alice", "stone", 3)` (empties the whole inventory, armor and off hand too, and leaves exactly 3 in the hand), `bot.heldItem`, `bot.inventoryCount("stone")` |
| What a bot knows | `bot.died` (this bot died since its last `clear()`; another player's death does not count), `bot.rainLevel` / `bot.thunderLevel` (last told by the server; 0 to 1), `bot.blockPosition` |
| The world | `env.gather(...names)` (players next to the first), `env.setBlock`, `env.fill`, `env.count("oak_leaves", from, to)`, `env.teleport` (`{ world }` for another dimension), `await env.forceload(from, to, { world })` (`[x, z]` pairs; other positions are `{ x, y, z }` objects), `env.setWorldBorder({ size, center, world })` / `env.worldBorderSize(world)`, `env.spectate(...names)`, `env.absorb(...names)`, `env.teleportAnswers(name)`, `blockCentre(x, y, z)`, `env.helper("e2espawn cow Bessie 0 -60 2")` |
| A console test | `await env.matches("minecraft:execute in minecraft:the_end if entity @e[type=item,x=0,y=64,z=0,distance=..16]")` returns the count (0 when the test failed) and throws when nothing is answered; `env.waitForPlayerAt(name, at, { world })`, `env.waitForBlock(at, "minecraft:water")` |
| Another plugin reacting | `await env.listen("org.bukkit.event.world.PortalCreateEvent")`, then `env.events(env.server.mark(), "PortalCreateEvent")` after the action: Paper only (on a proxy: `await env.helper("e2elisten <event class>")`; its lines carry `allowed=`, which `events` does not parse). `name` is the simple name of the concrete event class; each call has `cancelled`, `player`, `entity`, `world` (the destination for a teleport) and `reason` (portal create reason, teleport cause), best effort from the getters the event has (the raw line is `E2E EVENT name=... cancelled=... player=... world=... reason=...`). `e2ecancel <event class>` cancels it first |
| Permissions | `dependencies: ["luckperms"]`; `env.permission(player, node, "true" \| "false" \| "unset")` for one player, `env.grant(node)` / `env.revoke(node)` for everyone (default group), on Paper and on the proxy. Awaited: they return once LuckPerms has answered, and throw when it does not (no `luckperms` dependency) or cannot find the player. A player may need a moment before the change applies: wait for the effect. Never `op` |
| Proxy state | `env.players()`, `env.serverOf(name)`, `env.waitForCommand(name)`, `env.execute(player, command)`, `env.backend(name)` |
| A refused login | `await env.tryJoin("Bob")` returns `{ joined: false, reason }` |
| Waiting | `env.act`, `env.settle`, `env.waitUntil(async () => ...)`, `server.runUntil(command, /pattern/)`, `bot.waitFor(...)`; `t.pause(ms, reason)` only for game time and "must not happen" windows, and then with a control |

Things learned the hard way (they cost an hour each):

- Console commands the harness sends are `minecraft:`-prefixed (`minecraft:tp`, `minecraft:execute in <dimension> run minecraft:tp`), because EssentialsX and similar plugins replace `tp`, `give`, `kill`, `weather`, `gamemode`, `effect`: unprefixed, the harness's own teleport silently failed. Name the vanilla command in your own `server.run(...)` calls and `setupCommands` too. Essentials also moves a teleport target away from water: set up water scenes with `minecraft:tp` or by block coordinates.
- `execute at <entity> if ...` prints nothing when the selector finds nothing, while `execute in <dimension> if ...` prints `Test failed`: select by coordinates (`@e[x=..,y=..,z=..,distance=..4]`), which `env.matches` expects.
- A dropped item is picked up again by the standing bot after about 2 s: a "nothing was dropped" check needs a server round trip after the use and a short window (well below 2 s), or the item is gone again.
- After `env.teleport`, the bot's first actions work because the harness answers every server teleport (`position_look`); it used to answer only the first, and the server then ignored block placements and looked like a plugin cancelling them.
- Void damage kills spectator bots too (it ignores game modes): give a bot that has to stay below the world `env.absorb(name)`.
- `worldborder center` takes block-centred coordinates for integers: `0 0` is `0.5 0.5`. `env.setWorldBorder` sends `x.0 z.0`.
- A plugin that opens its own port (Plan's web server on 8804) clashes between parallel servers: switch it off in the plugin's config (`files`), and add the plugin's data folder (`plugins/Plan`) to `reset` when its data must not survive from one scenario to the next.
- On a fresh End world the platform near the origin is overwritten by the dragon fight's exit portal: build far away (`x = 500`).
- `/minecraft:list` is not a command here: to see that the console answers, run `minecraft:time query daytime` (it prints `The time is ...`).
- The bots connect with the newest protocol mineflayer knows, through ViaVersion/ViaBackwards when the server is newer: rendering and some client-side behavior differ (the report says `translated`).
- `paper-e2e init` and `./gradlew build`: run `init` from the repository root or from `e2e/` (it finds the root);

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

## Upgrading to 0.5.0

Breaking changes:

- A `setupCommands` entry that the console rejects fails the scenario (it used to be ignored). Check gamerule names against the server version, and keep the plugin's own commands out of `setupCommands` (see the control run).
- In the `E2E EVENT` lines of `e2elisten`, `world=` is the **destination** world for player and entity teleports (portals included), not the source. The line gains `player=`, `entity=` and `reason=`.
- `ProxyEnv.grant`, `revoke` and `permission` return promises: `await` them (the lint says so).
- The implicit `server-errors` check covers the log from the start of the server, so an error logged while a plugin enables now fails every scenario; declare an error of a third-party plugin that appears on every start (EssentialsX's "unsupported server version") in `expectedErrors` with the reason.
- The harness's console commands are `minecraft:`-prefixed, and the bot answers every server teleport.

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
