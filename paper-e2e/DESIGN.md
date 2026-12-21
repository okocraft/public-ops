# Paper E2E: one entry point for agents and releases (design draft)

Status: implemented as a first version (0.x) in this package, and tried on four plugins (Hugs, FastLeafDecay for Paper; VelocityCommandAliases, ServerConnector for Velocity). Delivery option B (a tarball attached to a GitHub Release) is what the implementation uses. This document keeps the reasoning; [README.md](README.md) is the reference for how to use it.

## Decisions already made

| Question | Decision |
| --- | --- |
| Main user | An agent verifying its own change on a real server and reporting evidence (CI is secondary). |
| CI | Before a release, started by hand (`workflow_dispatch`). Not on every pull request. |
| Scenarios | In each plugin repository, under `e2e/`, next to the code (the planned `OP-xxx` of `TESTING.md` map to files). |
| Distribution | An npm-style package with a CLI, not a Gradle plugin and not a Docker image. |

## Problem

Today the skill says "clone public-ops, build the helper plugin, run `prepare`, copy jars by hand, run `run` with eight flags". Every step is a place for an agent to guess wrong, nothing is pinned per repository, and the scenarios have no home. The Gradle side already has `runServer` (Kansokusha also runs an in-server fixture plugin as a Gradle test, `paperExternalApiIntegrationTest`), but that has no real client.

Keep both: **in-server fixture tests** (Gradle, no bots, run by `./gradlew check` when the server side is all that matters) and **E2E with bots** (this design: what a client sees, commands, permissions, several plugins together).

## Target experience

In a plugin repository:

```
e2e/
  e2e.config.json          # versions and plugins, see below
  op-001-xxx.scenario.ts   # one file per planned operation
  package.json + lockfile  # pins the harness version (Renovate updates it)
```

```sh
./gradlew build
npx paper-e2e run            # everything: prepare (cached), install jars, run scenarios, report
npx paper-e2e run --only OP-001
```

`run` does what the README's quick start does by hand: resolves the Minecraft version, downloads and caches Paper (SHA-256 verified) under `.e2e/`, copies the plugin jars and the helper plugin, applies per-scenario resets, starts each scenario on a fresh server, and writes `build/e2e/report.md` and `results.json`. Exit code is non-zero on a failure; `UNVERIFIED` is reported, not hidden.

### `e2e.config.json`

```json
{
  "minecraft": { "fromCatalog": "../gradle/libs.versions.toml#paper" },
  "dependencies": ["luckperms", { "url": "...", "sha256": "..." }]
}
```

- `minecraft.fromCatalog` reads the Paper version from the version catalog (`26.3.build.273-stable` gives Minecraft `26.3`), so the E2E version cannot drift from the build: Renovate bumps one place.
- `plugins` are globs of jars the repository's own build produced (with gradle-plugins v2, the plugin jar of every module is in the root `build/libs`).
- `dependencies` are other plugins the scenario needs. LuckPerms stays a built-in; anything else is a URL with a SHA-256 (or a Hangar/Modrinth slug).
- Java is found from `JAVA_HOME` or `--java`; the CLI states the version it needs and fails early with a clear message.

## Decision 1: how the package is delivered

All three give `npx paper-e2e ...` and a pinned version per repository. The helper plugin jar travels inside the package (built and tested with the same version of the harness), so there is no separate download and no version skew between the harness and the helper.

### Option A: public npm registry (`@okocraft/paper-e2e`)

- Released from `okocraft/public-ops` by a GitHub Actions workflow with npm trusted publishing (provenance, no long-lived token). The workflow builds the helper jar and packs it into the tarball.
- Repositories pin it in `e2e/package.json`; Renovate bumps it like any dependency.
- Pros: the standard path; semver; `npx` just works.
- Cons: needs an npm organization and the one-time trusted publisher setup; one more public registry artifact to maintain.

### Option B: tarball attached to a GitHub Release (no registry) — recommended

- The same `npm pack` output is attached to a `paper-e2e-vX.Y.Z` release of `okocraft/public-ops`. Repositories keep only the version (`paperE2e` in `e2e/e2e.config.json`) and install nothing. Integrity is defended on the shared side: the release workflow attests the build provenance, the shared E2E workflow validates the version, builds the URL itself and verifies the attestation, and the package ships `npm-shrinkwrap.json` for its own dependencies.
- Renovate: one custom manager (a regex manager on the `github-releases` datasource) in the shared `okocraft/renovate-config` (a new `paper-e2e/renovate.json5` preset). It is written once and each repository only adds one `extends` line, so it is not a per-repository cost.
- Pros: no npm account or organization; nothing new to trust besides GitHub; public release assets need no authentication.
- Cons: URL dependencies are a little less familiar than a registry name; the first release needs the pack-and-attach step in a workflow.

### Option C: its own repository used as a git dependency

- Move `paper-e2e` to `okocraft/paper-e2e`, consumed as `github:okocraft/paper-e2e#vX.Y.Z`. The helper jar is attached to the release and fetched (with its SHA-256 in the package) on first `run`.
- Pros: Renovate understands git tags natively; clear ownership and issue tracker.
- Cons: a new repository, and the helper jar is fetched at run time (one more network step, and a second place where versions meet).

Recommendation: **B**. Once the Renovate manager lives in the shared config, its main drawback is gone, and it needs no account. It keeps the repository layout of A, so moving to the npm registry later changes only the dependency line.

## Decision 2: where scenario authoring support lives

- The harness exports `scenario`/`proxyScenario` and the types as the package's public API (already shaped this way); `e2e/` needs only the package and TypeScript type-stripping (Node 24+), no build step.
- `paper-e2e init` writes `e2e/` (a minimal config and an example scenario; nothing is installed in the repository, and `.e2e/` ignores itself). Everything shared by repositories (defaults, TypeScript, tsconfig) ships in the package, so an agent starting from `TESTING.md` has a template instead of reading the harness source.
- The existing skills change from "how to assemble the environment" to "how to write scenarios and read the report": the *environment* stage becomes one command.

## Decision 3: CI shape (pre-release, manual)

A reusable workflow `okocraft/workflows/.github/workflows/paper-e2e.yml` (`workflow_call`) that:

1. builds the plugin with Gradle (`./gradlew build`),
2. sets up Node and Java 25,
3. restores the Paper/CDS cache keyed by the Minecraft version,
4. runs `npx paper-e2e run --parallel <cores>`,
5. uploads `build/e2e` as an artifact and writes the report to the job summary.

Each repository adds a three-line `e2e.yml` with `on: workflow_dispatch` that calls it; the release runbook (`public-ops/releaser/RUNBOOK.md`) gets one step: "run E2E and attach the result to the release notes if the repository has `e2e/`". Cost: a repository with 10 scenarios takes a few minutes with `--parallel`.

Not included on purpose: running on every pull request (slow and flaky-prone for little extra signal), and Folia (the helper plugin is Paper-only; the guideline already says a Paper run proves nothing about Folia).

A later, cheap addition if wanted: also trigger the workflow from a Renovate pull request that bumps `paper`, because a Minecraft update is the case where E2E finds regressions that unit tests cannot.

## Risks and open points

- **Client version lag.** mineflayer lags Minecraft; the harness already switches to ViaVersion/ViaBackwards and the report states it. The CLI keeps surfacing this at the top of the report.
- **Flakiness.** Fixed sleeps for negative checks are the main source; the guideline (control for every negative) stays mandatory, and the CLI can rerun a failed scenario once and report both runs (never "retry until green").
- **Supply chain.** The package downloads Paper and plugins at run time: every download keeps a SHA-256 or the API's checksum; the package pins dependencies by lockfile and uses a minimum release age in the pnpm settings.
- **Helper plugin build.** `helper-plugin` still uses the v1 `jcommon` setup and the old `paperweight-mappings-namespace` manifest; it should move to gradle-plugins v2 (`paper-plugin`) as part of packaging.
- **Agent sandboxes** need network (Paper's API, Hangar) and a Java 25: the CLI checks both before doing anything slow.

## Rollout

1. Package the harness (public API, `run` / `init`, config file, cached prepare) in `public-ops` with the existing tests, and cut the first release (Decision 1).
2. Pilot in two repositories that already have a `TESTING.md` (Hugs, FastLeafDecay): `init`, write 2-3 scenarios, run them as an agent, fix what the experience shows.
3. Update the skill and guideline (stage 1 becomes `npx paper-e2e run`; "do not copy the harness" stays).
4. Add the reusable workflow and the release runbook step; roll out to other repositories as their `TESTING.md` is written.

## What building it changed

- **Velocity** is supported the same way: `platform: "velocity"` starts a Velocity proxy (under a second) with plain Paper backends for the players to stay on (a Velocity plugin cannot be exercised without players on a server), and bots connect to the proxy. Plugins that need their Paper half (Paper plus Velocity together) are out of scope for now. The proxy scenarios have their own `proxyScenario` and `ProxyEnv`.
- **A control run** (`--control`: the plugin under test is not installed) became a first-class feature. It was the cheapest way to show that a check can fail, which matters for negative checks ("nothing happens"). Mutating the plugin (for example removing a cooldown) was the second way, and also worked. Its cost is the timeouts of the checks that wait for something the missing plugin never does, so a control run stops each scenario at its first failing check (0.7.0): the exit-code rule (one failing check that is not a crash) is already settled at that point. Shortening the timeouts instead would hide a positive check that only succeeds late.
- **Observation helpers** came from the pilots: sounds (with ids learned from the server, because the client registry is not reliable for new versions), particles, block counts, breaking blocks as a player, cancelling an event from another "plugin", `waitUntil`/`waitForCommand` instead of sleeps.
- **Skipped scenarios** (`skip: "reason"`, 0.6.0) are the home of behavior the owner has not decided on yet. The author writes the scenario with the behavior they consider correct and skips it; the alternatives were worse (a scenario weakened to match the plugin hides the question, a failing scenario blocks every release run and teaches people to ignore red). Decisions: the reason is mandatory and a string literal (it is what the owner reads); a skipped scenario starts no server, yields one `SKIPPED` result `<id>:skipped` (not PASS/FAIL/UNVERIFIED, never in the exit code) and is listed first in the report in its own section; the plan check, types and lint still apply, so the plan item stays covered and the source cannot rot; `--control` leaves it out of its gate; `--only <id>` and `--include-skipped` run it for investigation, and the results keep their real status but carry the `skipReason`, which excludes them from the counts and the exit code. The shared CI workflow needs no change: it only uses the exit code and appends `report.md` (with the skipped section) to the job summary.
- The package ships compiled JavaScript (Node does not strip types inside `node_modules`); scenarios stay TypeScript in the repository.
- Versions are not duplicated: the Paper and Velocity versions come from the repository's version catalog, so Renovate bumps one place.

## Still open

- The Renovate preset for the tarball URL (in `okocraft/renovate-config`) and the reusable CI workflow (in `okocraft/workflows`), both proposed in their own pull requests.
- Folia, and Paper plus Velocity together.
- Whether `paper-e2e run` should rerun a failed scenario once and report both runs (the guideline forbids "retry until green", so it would have to be explicit).
