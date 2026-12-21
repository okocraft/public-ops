import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { chooseClientVersion } from "./bot.ts";
import type { ResolvedConfig } from "./config.ts";
import { Recorder, type CheckResult } from "./recorder.ts";
import {
  downloadHangarPlugin,
  downloadLuckPerms,
  downloadPaper,
  downloadVelocity,
  downloadVerified,
  paperBuildId,
} from "./download.ts";
import { loadPlan } from "./plan.ts";
import { PACKAGE_ROOT } from "./self-resolution.ts";
import { runProxyScenarios } from "./proxy-runner.ts";
import { runScenarios } from "./runner.ts";
import { assertSkipReasons, skipPlan, withSkipped } from "./skip.ts";
import type { AnyScenario, ProxyScenario, Scenario } from "./scenario.ts";

export interface RunOptions {
  readonly java: string;
  /** Report directory; default `<config dir>/.e2e/report`. */
  readonly out?: string;
  readonly only: readonly string[];
  /** Also run the skipped scenarios (`skip: "..."`), for investigation; their results never count. */
  readonly includeSkipped?: boolean;
  readonly parallel: number;
  /** Port of the first server; without it every scenario gets a free port. */
  readonly basePort?: number | undefined;
  readonly cds: boolean;
  readonly recordPackets?: RegExp;
  /** Download Paper, ViaVersion and the other plugins again even when they are cached. */
  readonly refresh: boolean;
  /**
   * A control run: the plugin jars under test are not installed. Checks that prove the plugin's
   * behavior are expected to FAIL (showing that they can), and checks of the platform's own
   * behavior still pass. The report says so at the top.
   */
  readonly control?: boolean;
}

/** The helper plugin jar shipped with this package (or the one `PAPER_E2E_HELPER_JAR` names). */
export function helperJar(platform: "paper" | "velocity" = "paper"): string {
  const override = platform === "paper" ? "PAPER_E2E_HELPER_JAR" : "VELOCITY_E2E_HELPER_JAR";
  const file = process.env[override] ?? join(PACKAGE_ROOT, "helpers", `${platform}-e2e-helper.jar`);
  if (!existsSync(file)) {
    throw new Error(
      `The helper plugin ${file} does not exist. In a checkout, run "pnpm run build:helpers".`,
    );
  }
  return file;
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** The first line of `java -version` (it prints to stderr). */
function javaVersion(java: string): string {
  const result = spawnSync(java, ["-version"], { encoding: "utf8" });
  return `${result.stderr}${result.stdout}`.split("\n")[0]?.trim() || "unknown";
}

function tryRun(file: string, args: string[], cwd: string): string {
  try {
    return execFileSync(file, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd,
    }).trim();
  } catch {
    return "unknown";
  }
}

/** The `<version> <build>` a prepared server or proxy directory was made for. */
function readMarker(file: string): { version: string; build: number } | null {
  if (!existsSync(file)) {
    return null;
  }
  const [version, build] = readFileSync(file, "utf8").trim().split(" ");
  return version === undefined || build === undefined || !Number.isInteger(Number(build))
    ? null
    : { version, build: Number(build) };
}

/**
 * Empties the download cache when it is asked for (`--refresh`) or when it was filled for another
 * Minecraft version: ViaVersion, ViaBackwards and the other plugins are not valid for every version.
 */
function ensureCache(root: string, key: string, refresh: boolean): void {
  const cache = join(root, "cache");
  const stamp = join(cache, ".for");
  if (refresh || !existsSync(stamp) || readFileSync(stamp, "utf8") !== key) {
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(cache, { recursive: true });
    writeFileSync(stamp, key);
  }
}

export interface PreparedServer {
  readonly dir: string;
  readonly paperBuild: number;
  readonly clientVersion: string;
  readonly needsTranslation: boolean;
  /** What the report records: every jar that was installed, with its checksum. */
  readonly installed: readonly {
    readonly role: string;
    readonly name: string;
    readonly sha256: string;
  }[];
}

/** `<e2e dir>/.e2e`, which ignores itself in Git so that no repository needs a `.gitignore` entry. */
export function ensureWorkDir(dir: string): string {
  const root = join(dir, ".e2e");
  mkdirSync(root, { recursive: true });
  const ignore = join(root, ".gitignore");
  if (!existsSync(ignore)) {
    writeFileSync(ignore, "*\n");
  }
  return root;
}

/**
 * Makes `<e2e dir>/.e2e/server` ready: the Paper build the project compiles against, the helper
 * plugin, ViaVersion/ViaBackwards when the bot library cannot speak the version, the declared
 * dependencies, and the plugin jars. Downloads are cached in `.e2e/cache`; the jars in `plugins/`
 * are replaced on every run, so what is installed is exactly what the config lists.
 */
export async function prepareServer(
  config: ResolvedConfig,
  refresh: boolean,
  control = false,
): Promise<PreparedServer> {
  const root = ensureWorkDir(config.dir);
  const serverDir = join(root, "server");
  const cache = join(root, "cache");
  const marker = join(serverDir, ".e2e-paper");
  mkdirSync(cache, { recursive: true });

  const cached = readMarker(marker);
  let build: number;
  try {
    build = await paperBuildId(config.minecraft, config.build);
  } catch (error) {
    // Offline: reuse the cached server only when it is exactly the version that is asked for.
    if (
      cached === null ||
      cached.version !== config.minecraft ||
      (config.build !== null && cached.build !== config.build)
    ) {
      throw error;
    }
    console.warn(
      `Could not reach the Paper API (${(error as Error).message}); using the cached build ${cached.build}.`,
    );
    build = cached.build;
  }
  if (refresh || cached === null || cached.version !== config.minecraft || cached.build !== build) {
    console.log(`Downloading Paper ${config.minecraft} build ${build}...`);
    // Into a new directory first: a failed download must not destroy a working server.
    const next = `${serverDir}.new`;
    rmSync(next, { recursive: true, force: true });
    await downloadPaper(config.minecraft, next, build);
    writeFileSync(join(next, ".e2e-paper"), `${config.minecraft} ${build}`);
    rmSync(serverDir, { recursive: true, force: true });
    renameSync(next, serverDir);
  }

  const plugins = join(serverDir, "plugins");
  mkdirSync(plugins, { recursive: true });
  for (const entry of readdirSync(plugins)) {
    if (entry.endsWith(".jar")) {
      rmSync(join(plugins, entry));
    }
  }

  const installed: { role: string; name: string; sha256: string }[] = [];
  const install = (role: string, file: string): void => {
    const target = join(plugins, basename(file));
    copyFileSync(file, target);
    installed.push({ role, name: basename(file), sha256: sha256(file) });
  };

  const client = chooseClientVersion(config.minecraft);
  if (client.needsTranslation) {
    for (const slug of ["ViaVersion", "ViaBackwards"]) {
      const cachedJar = readdirSync(cache).find((name) => name.startsWith(`${slug}-`));
      install(
        "protocol translation",
        cachedJar === undefined ? await cacheHangar(slug, cache) : join(cache, cachedJar),
      );
    }
  }
  install("helper", helperJar());
  for (const dependency of config.dependencies) {
    if (dependency === "luckperms") {
      const cachedJar = readdirSync(cache).find((name) => /^LuckPerms-Bukkit/i.test(name));
      install(
        "dependency",
        cachedJar === undefined ? await cacheLuckPerms(cache) : join(cache, cachedJar),
      );
    } else {
      const name = dependency.name ?? `${dependency.sha256.slice(0, 12)}.jar`;
      install("dependency", await downloadVerified(dependency.url, dependency.sha256, cache, name));
    }
  }
  if (!control) {
    for (const jar of config.plugins) {
      install("plugin under test", jar);
    }
  }
  return {
    dir: serverDir,
    paperBuild: build,
    clientVersion: client.version,
    needsTranslation: client.needsTranslation,
    installed,
  };
}

/** Downloads a Hangar plugin into the cache (the download helper writes to `<dir>/plugins`). */
async function cacheHangar(slug: string, cache: string): Promise<string> {
  const scratch = join(cache, ".hangar");
  const file = await downloadHangarPlugin(slug, scratch);
  const target = join(cache, basename(file));
  copyFileSync(file, target);
  rmSync(scratch, { recursive: true, force: true });
  return target;
}

async function cacheLuckPerms(
  cache: string,
  platform: "bukkit" | "velocity" = "bukkit",
): Promise<string> {
  const scratch = join(cache, ".luckperms");
  const file = await downloadLuckPerms(scratch, platform);
  const target = join(cache, basename(file));
  copyFileSync(file, target);
  rmSync(scratch, { recursive: true, force: true });
  return target;
}

async function loadScenarios(files: readonly string[]): Promise<AnyScenario[]> {
  const scenarios: AnyScenario[] = [];
  for (const file of files) {
    const loaded = (await import(resolve(file))) as { default?: Scenario | readonly Scenario[] };
    if (loaded.default === undefined) {
      throw new Error(`${file} has no default export. Use: export default scenario({ ... })`);
    }
    if (Array.isArray(loaded.default)) {
      throw new Error(
        `${file} exports an array: one scenario per file, named after its plan item.`,
      );
    }
    scenarios.push(loaded.default as Scenario);
  }
  assertSkipReasons(scenarios);
  const seen = new Set<string>();
  for (const scenario of scenarios) {
    if (seen.has(scenario.id)) {
      throw new Error(`Two scenarios have the id ${scenario.id}.`);
    }
    seen.add(scenario.id);
  }
  return scenarios;
}

export interface PreparedProxy {
  readonly dir: string;
  readonly velocityBuild: number;
  readonly installed: PreparedServer["installed"];
}

/**
 * Makes `<e2e dir>/.e2e/proxy` ready: the Velocity version the project compiles against, the helper
 * plugin, the declared dependencies and the plugin jars. The backends are plain Paper servers
 * prepared by {@link prepareServer} without any plugin of the project.
 */
export async function prepareProxy(
  config: ResolvedConfig,
  refresh: boolean,
  control: boolean,
): Promise<PreparedProxy> {
  if (config.velocity === null) {
    throw new Error("platform velocity needs a velocity version.");
  }
  const root = ensureWorkDir(config.dir);
  const dir = join(root, "proxy");
  const cache = join(root, "cache");
  const marker = join(dir, ".e2e-velocity");
  mkdirSync(cache, { recursive: true });
  const cached = readMarker(marker);
  const latest = await getVelocityBuild(config.velocity);
  if (latest === null && (cached === null || cached.version !== config.velocity)) {
    throw new Error(
      `Could not look up Velocity ${config.velocity} and there is no cached copy of it. Is the version right, and is the network reachable?`,
    );
  }
  const build = latest ?? (cached?.build as number);
  if (refresh || cached === null || cached.version !== config.velocity || cached.build !== build) {
    console.log(`Downloading Velocity ${config.velocity} build ${build}...`);
    const next = `${dir}.new`;
    rmSync(next, { recursive: true, force: true });
    await downloadVelocity(config.velocity, next, build);
    writeFileSync(join(next, ".e2e-velocity"), `${config.velocity} ${build}`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(next, dir);
  }
  const plugins = join(dir, "plugins");
  mkdirSync(plugins, { recursive: true });
  for (const entry of readdirSync(plugins)) {
    if (entry.endsWith(".jar")) {
      rmSync(join(plugins, entry));
    }
  }
  const installed: PreparedServer["installed"][number][] = [];
  const install = (role: string, file: string): void => {
    copyFileSync(file, join(plugins, basename(file)));
    installed.push({ role, name: basename(file), sha256: sha256(file) });
  };
  install("helper", helperJar("velocity"));
  for (const dependency of config.dependencies) {
    if (dependency === "luckperms") {
      const cachedJar = readdirSync(cache).find((name) => /^LuckPerms-Velocity/i.test(name));
      install(
        "dependency",
        cachedJar === undefined ? await cacheLuckPerms(cache, "velocity") : join(cache, cachedJar),
      );
    } else {
      const name = dependency.name ?? `${dependency.sha256.slice(0, 12)}.jar`;
      install("dependency", await downloadVerified(dependency.url, dependency.sha256, cache, name));
    }
  }
  if (!control) {
    for (const jar of config.plugins) {
      install("plugin under test", jar);
    }
  }
  return { dir, velocityBuild: build, installed };
}

async function getVelocityBuild(version: string): Promise<number | null> {
  try {
    const response = await fetch(
      `https://fill.papermc.io/v3/projects/velocity/versions/${version}/builds/latest`,
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return ((await response.json()) as { id: number }).id;
  } catch (error) {
    console.warn(
      `Could not reach the Velocity API (${(error as Error).message}); using the cached build.`,
    );
    return null;
  }
}

/**
 * The scenarios in which nothing failed. In a control run (the plugin under test is not installed)
 * a scenario whose checks all pass proves nothing about the plugin. A crash does not count as a
 * failing check.
 */
export function vacuousScenarios(results: readonly CheckResult[]): string[] {
  const failing = new Set(
    results.filter((r) => r.status === "FAIL" && !r.id.endsWith(":crash")).map(scenarioOf),
  );
  // A skipped scenario is not part of the gate: its behavior is undecided.
  return [...new Set(results.filter((r) => r.skipReason === undefined).map(scenarioOf))].filter(
    (id) => !failing.has(id),
  );
}

function scenarioOf(result: CheckResult): string {
  return result.id.split(":")[0] ?? result.id;
}

/**
 * The scenarios that threw before they finished (a result with the id `<scenario>:crash`).
 */
export function crashedScenarios(results: readonly CheckResult[]): string[] {
  return results.filter((r) => r.id.endsWith(":crash")).map(scenarioOf);
}

/**
 * The exit code of a run. A normal run fails when a check fails or is UNVERIFIED (a crash is a
 * FAIL). A control run succeeds when every scenario has a check that FAILED without the plugin,
 * because that shows the scenario can fail. A scenario that crashed does not count: it did not
 * show that a check can fail, only that the scenario could not run. This is the rule of every run,
 * local or in CI, because both run this function.
 */
export function exitCode(results: readonly CheckResult[], control: boolean): number {
  if (!control) {
    // An UNVERIFIED result is something nobody saw: it fails the run so that it is decided, not skipped.
    // The results of a skipped scenario never count.
    return results.some((r) => r.skipReason === undefined && r.status !== "PASS") ? 1 : 0;
  }
  const vacuous = vacuousScenarios(results);
  if (vacuous.length > 0) {
    const crashed = new Set(crashedScenarios(results));
    const crashes = vacuous.filter((id) => crashed.has(id));
    const passing = vacuous.filter((id) => !crashed.has(id));
    if (passing.length > 0) {
      console.error(
        `Control run: nothing failed without the plugin in ${passing.join(", ")}. A scenario that passes without the plugin proves nothing: make a check depend on the plugin's behavior.`,
      );
    }
    if (crashes.length > 0) {
      console.error(
        `Control run: ${crashes.join(", ")} crashed (it threw) and no check of it failed. A crash does not show that a check can fail: make the scenario run without the plugin, so that its checks fail instead of the scenario aborting.`,
      );
    }
  }
  return vacuous.length > 0 ? 1 : 0;
}

/** The first lines of a report: the control banner, then where the code came from. */
function reportHead(config: ResolvedConfig, control: boolean | undefined): string[] {
  const commit = tryRun("git", ["rev-parse", "HEAD"], config.dir);
  const dirty =
    tryRun("git", ["status", "--porcelain"], config.dir) !== "" ? " (uncommitted changes)" : "";
  return [
    ...(control === true
      ? [
          "**CONTROL RUN: the plugin under test is not installed.** Checks of the plugin's behavior are expected to FAIL here; that shows they can.",
          "",
        ]
      : []),
    `- Commit: ${commit}${dirty}`,
  ];
}

/** `  - role: name (sha256 …)` lines of the jars a run installed. */
function jarLines(installed: readonly { role: string; name: string; sha256: string }[]): string[] {
  return installed.map((jar) => `  - ${jar.role}: ${jar.name} (sha256 ${jar.sha256.slice(0, 12)})`);
}

/**
 * Removes what an earlier run wrote into its report directory: the console logs (`logs/*.log`),
 * `report.md` and `results.json`, so that the directory describes this run only. Other files stay.
 * Give a control run its own `--out`, or it removes the report of the normal run.
 */
export function cleanReport(out: string): void {
  for (const name of ["report.md", "results.json"]) {
    rmSync(join(out, name), { force: true });
  }
  const logs = join(out, "logs");
  if (!existsSync(logs)) {
    return;
  }
  for (const name of readdirSync(logs)) {
    if (name.endsWith(".log")) {
      rmSync(join(logs, name), { force: true });
    }
  }
}

/** The report directory of a run, emptied of the previous run's files unless only some scenarios run. */
function prepareReportDir(config: ResolvedConfig, options: RunOptions): string {
  const out = resolve(options.out ?? join(config.dir, ".e2e", "report"));
  if (options.only.length === 0) {
    cleanReport(out);
  }
  return out;
}

/** Writes `report.md` and `results.json`, prints the report, and returns the exit code. */
function writeReport(out: string, header: string, recorder: Recorder, control: boolean): number {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), `${header}\n${recorder.toMarkdown()}\n`);
  writeFileSync(join(out, "results.json"), JSON.stringify(recorder.results, null, 2));
  console.log(`${header}\n${recorder.toMarkdown()}`);
  console.log(`Report: ${join(out, "report.md")}`);
  return exitCode(recorder.results, control);
}

/**
 * Starts the scenarios that are not skipped (and the skipped ones that were asked for), and returns
 * the results of all selected scenarios: a skipped scenario that was not started is a SKIPPED result.
 */
export async function runWithSkips<T extends AnyScenario>(
  selected: readonly T[],
  options: RunOptions,
  start: (run: T[]) => Promise<Recorder>,
): Promise<Recorder> {
  const { run, investigated } = skipPlan(selected, {
    includeSkipped: options.includeSkipped ?? false,
    only: options.only,
  });
  for (const scenario of investigated) {
    console.log(
      `Running ${scenario.id} for investigation: it is skipped (${scenario.skip}), so its results are not counted.`,
    );
  }
  const started = run.length === 0 ? [] : (await start(run)).results;
  const recorder = new Recorder();
  recorder.append(withSkipped(selected, started));
  return recorder;
}

/** Runs the project's scenarios and writes `report.md` and `results.json`. Returns the exit code. */
export async function runProject(config: ResolvedConfig, options: RunOptions): Promise<number> {
  if (config.platform === "velocity") {
    return await runProxyProject(config, options);
  }
  ensureCache(join(config.dir, ".e2e"), config.minecraft, options.refresh);
  const prepared = await prepareServer(config, options.refresh, options.control ?? false);
  const all = await loadPlatformScenarios(config);
  const selected = select(all, options.only);

  const out = prepareReportDir(config, options);
  const recorder = await runWithSkips(selected as Scenario[], options, (run) =>
    runScenarios(run, {
      parallel: options.parallel,
      basePort: options.basePort,
      cds: options.cds,
      stopOnFailure: options.control === true,
      env: {
        server: { dir: prepared.dir, java: options.java },
        clientVersion: prepared.clientVersion,
        resetPaths: ["plugins/E2EHelper", ...config.reset],
        ...(options.recordPackets === undefined ? {} : { recordPackets: options.recordPackets }),
      },
      logDir: join(out, "logs"),
      plan: loadPlan(config.plan),
    }),
  );

  const header = [
    ...reportHead(config, options.control),
    `- Paper: ${config.minecraft} build ${prepared.paperBuild}`,
    `- Java: ${javaVersion(options.java)}`,
    `- Client protocol: ${prepared.clientVersion}${prepared.needsTranslation ? " (translated by ViaVersion/ViaBackwards: client-side display may differ from a native client)" : " (native)"}`,
    "- Installed jars:",
    ...jarLines(prepared.installed),
    "",
  ].join("\n");
  return writeReport(out, header, recorder, options.control === true);
}

async function loadPlatformScenarios(config: ResolvedConfig): Promise<AnyScenario[]> {
  const all = await loadScenarios(config.scenarios);
  const wrong = all.filter(
    (scenario) => ("platform" in scenario ? "velocity" : "paper") !== config.platform,
  );
  if (wrong.length > 0) {
    throw new Error(
      `The project's platform is ${config.platform}, but ${wrong.map((s) => s.id).join(", ")} ${config.platform === "paper" ? "use proxyScenario" : "use scenario"}.`,
    );
  }
  return all;
}

function select<T extends AnyScenario>(all: readonly T[], only: readonly string[]): T[] {
  const unknown = only.filter((id) => !all.some((s) => s.id === id));
  const selected = only.length === 0 ? [...all] : all.filter((s) => only.includes(s.id));
  if (unknown.length > 0 || selected.length === 0) {
    throw new Error(
      `No scenario matches --only ${unknown.join(", ")}. Known: ${all.map((s) => s.id).join(", ")}`,
    );
  }
  return selected;
}

async function runProxyProject(config: ResolvedConfig, options: RunOptions): Promise<number> {
  if (config.minecraft === "") {
    throw new Error(
      'platform velocity needs "backend": { "minecraft": "<Paper version>" } in the config.',
    );
  }
  ensureCache(join(config.dir, ".e2e"), config.minecraft, options.refresh);
  const proxy = await prepareProxy(config, options.refresh, options.control ?? false);
  const backend = await prepareServer(
    { ...config, platform: "paper", plugins: [], dependencies: [] },
    options.refresh,
    false,
  );
  const all = await loadPlatformScenarios(config);
  const selected = select(all, options.only) as ProxyScenario[];
  const out = prepareReportDir(config, options);
  const recorder = await runWithSkips(selected, options, (run) =>
    runProxyScenarios(run, {
      proxyDir: proxy.dir,
      backendDir: backend.dir,
      java: options.java,
      clientVersion: backend.clientVersion,
      resetPaths: ["plugins/E2EHelper", ...config.reset],
      parallel: options.parallel,
      basePort: options.basePort,
      cds: options.cds,
      stopOnFailure: options.control === true,
      ...(options.recordPackets === undefined ? {} : { recordPackets: options.recordPackets }),
      logDir: join(out, "logs"),
      plan: loadPlan(config.plan),
    }),
  );
  const header = [
    ...reportHead(config, options.control),
    `- Velocity: ${config.velocity ?? "unknown"} build ${proxy.velocityBuild}`,
    `- Backend servers: Paper ${config.minecraft} build ${backend.paperBuild} (plain, without the plugin under test)`,
    `- Java: ${javaVersion(options.java)}`,
    `- Client protocol: ${backend.clientVersion}${backend.needsTranslation ? " (the backends run ViaVersion/ViaBackwards: client-side display may differ from a native client)" : " (native)"}`,
    "- Installed jars (proxy):",
    ...jarLines(proxy.installed),
    "",
  ].join("\n");
  return writeReport(out, header, recorder, options.control === true);
}
