import { existsSync, globSync, readFileSync } from "node:fs";
import { pluginDataName } from "./jar.ts";
import { dirname, isAbsolute, resolve } from "node:path";

/** A plugin the scenarios need besides the one under test. */
export type DependencySpec =
  | "luckperms"
  | { readonly url: string; readonly sha256: string; readonly name?: string };

/** `e2e.config.json` as written by a person; see {@link parseConfig}. */
export interface RawConfig {
  /** The version of `@okocraft/paper-e2e` the scenarios were written for (`1.2.3`). */
  readonly paperE2e?: string;
  readonly platform?: "paper" | "velocity";
  /**
   * paper: the Minecraft version, or where to read it from (the Paper version of the version
   * catalog). velocity: not used (see `backend`).
   */
  readonly minecraft?: string | { readonly fromCatalog: string };
  /** velocity: the Velocity version, or where to read it from (a plain version such as `4.3.1`). */
  readonly velocity?: string | { readonly fromCatalog: string };
  /**
   * velocity: the Paper version of the backend servers the players stay on, for example
   * `{ "minecraft": "26.3" }`. A plain Paper without plugins; the plugin under test runs on the proxy.
   */
  readonly backend?: { readonly minecraft: string };
  /** Globs of the plugin jars to install, relative to the config file (default `../build/libs/*.jar`). */
  readonly plugins?: readonly string[];
  readonly dependencies?: readonly DependencySpec[];
  /**
   * Paths relative to the server directory that are deleted before every scenario, in addition to
   * the defaults: the data folder of each plugin jar (and of LuckPerms), and on Paper `ops.json` and
   * `usercache.json`.
   */
  readonly reset?: readonly string[];
  /** The test plan (default `../TESTING.md`), relative to the config file. */
  readonly plan?: string;
  /** Plan ID prefixes that need a scenario each (default `["BT", "OP"]`). */
  readonly automate?: readonly string[];
  /** Globs of the scenario files, relative to the config file (default `*.scenario.ts`). */
  readonly scenarios?: readonly string[];
}

export interface ResolvedConfig {
  readonly dir: string;
  readonly paperE2e: string | null;
  readonly platform: "paper" | "velocity";
  /** The Minecraft version of the Paper server (or of the backends of a proxy), such as `26.3`. */
  readonly minecraft: string;
  /** The Paper build the project compiles against, when the catalog pins one. */
  readonly build: number | null;
  /** The Velocity version (platform `velocity`). */
  readonly velocity: string | null;
  readonly plugins: readonly string[];
  readonly dependencies: readonly DependencySpec[];
  readonly reset: readonly string[];
  readonly scenarios: readonly string[];
  /** Absolute path of the test plan; it may not exist. */
  readonly plan: string;
  readonly automate: readonly string[];
}

export class ConfigError extends Error {}

function fail(message: string): never {
  throw new ConfigError(message);
}

function stringList(value: unknown, key: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    fail(`"${key}" must be an array of strings.`);
  }
  return value as string[];
}

/** Validates the parsed JSON of a config file. Unknown keys are errors: a typo must not be ignored. */
export function parseConfig(json: unknown): RawConfig {
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    fail("The config must be a JSON object.");
  }
  const object = json as Record<string, unknown>;
  const known = [
    "paperE2e",
    "platform",
    "minecraft",
    "velocity",
    "backend",
    "plugins",
    "dependencies",
    "reset",
    "scenarios",
    "plan",
    "automate",
  ];
  const unknown = Object.keys(object).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    fail(`Unknown key(s) in the config: ${unknown.join(", ")}. Known: ${known.join(", ")}.`);
  }
  const paperE2e = object["paperE2e"];
  if (
    paperE2e !== undefined &&
    (typeof paperE2e !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(paperE2e))
  ) {
    fail(`"paperE2e" must be a version such as "0.2.0".`);
  }
  if (object["plan"] !== undefined && typeof object["plan"] !== "string") {
    fail(`"plan" must be a path.`);
  }
  const platform = object["platform"] ?? "paper";
  if (platform !== "paper" && platform !== "velocity") {
    fail(`"platform" must be "paper" or "velocity".`);
  }
  const versionKey = platform === "paper" ? "minecraft" : "velocity";
  const version = object[versionKey];
  const catalog = (version as { fromCatalog?: unknown } | null)?.fromCatalog;
  if (typeof version !== "string" && typeof catalog !== "string") {
    fail(
      `"${versionKey}" must be a version or { "fromCatalog": "<path>#<key>" } (platform ${platform}).`,
    );
  }
  const backend = object["backend"] as { minecraft?: unknown } | null | undefined;
  if (
    platform === "velocity" &&
    (typeof backend !== "object" || backend === null || typeof backend.minecraft !== "string")
  ) {
    fail(`A velocity project needs "backend": { "minecraft": "<Paper version>" }.`);
  }
  const dependencies = (object["dependencies"] ?? []) as unknown[];
  if (!Array.isArray(dependencies)) {
    fail(`"dependencies" must be an array.`);
  }
  for (const dependency of dependencies) {
    const d = dependency as { url?: unknown; sha256?: unknown; name?: unknown } | string;
    const valid =
      d === "luckperms" ||
      (typeof d === "object" &&
        d !== null &&
        typeof d.url === "string" &&
        typeof d.sha256 === "string" &&
        /^[0-9a-f]{64}$/.test(d.sha256) &&
        (d.name === undefined || typeof d.name === "string"));
    if (!valid) {
      fail(
        `A dependency must be "luckperms" or { "url": "...", "sha256": "<64 hex digits>" }: ${JSON.stringify(dependency)}`,
      );
    }
  }
  return {
    ...(paperE2e === undefined ? {} : { paperE2e }),
    platform,
    ...(object["minecraft"] === undefined
      ? {}
      : { minecraft: object["minecraft"] as NonNullable<RawConfig["minecraft"]> }),
    ...(object["velocity"] === undefined
      ? {}
      : { velocity: object["velocity"] as NonNullable<RawConfig["velocity"]> }),
    ...(backend === undefined ? {} : { backend: backend as { minecraft: string } }),
    ...(object["plugins"] === undefined
      ? {}
      : { plugins: stringList(object["plugins"], "plugins") }),
    dependencies: dependencies as DependencySpec[],
    ...(object["reset"] === undefined ? {} : { reset: stringList(object["reset"], "reset") }),
    ...(object["plan"] === undefined ? {} : { plan: object["plan"] as string }),
    ...(object["automate"] === undefined
      ? {}
      : { automate: stringList(object["automate"], "automate") }),
    ...(object["scenarios"] === undefined
      ? {}
      : { scenarios: stringList(object["scenarios"], "scenarios") }),
  };
}

/**
 * Reads a version from a Gradle version catalog: `<path>#<key>`, where the key is in `[versions]`
 * (`paper = "26.3.build.273-stable"`). Returns the Minecraft version and the Paper build, if any.
 */
export function readCatalogVersion(
  reference: string,
  baseDir: string,
): { minecraft: string; build: number | null } {
  return parsePaperVersion(readCatalogValue(reference, baseDir));
}

/** The raw string of a `[versions]` entry: `<path>#<key>`. */
export function readCatalogValue(reference: string, baseDir: string): string {
  const [path, key] = reference.split("#");
  if (path === undefined || key === undefined || key === "") {
    fail(`"fromCatalog" must be "<path>#<key>", got "${reference}".`);
  }
  const file = resolve(baseDir, path);
  if (!existsSync(file)) {
    fail(`The version catalog ${file} does not exist.`);
  }
  const value = catalogVersion(readFileSync(file, "utf8"), key);
  if (value === null) {
    fail(`No version "${key}" in [versions] of ${file}.`);
  }
  return value;
}

/**
 * The string value of `key` in the `[versions]` table of a version catalog (TOML text), or `null`.
 * Tolerates a BOM, CRLF line ends, comments, blank lines after the header, indentation, and single
 * or double quotes; a key of the same name in another table (`[libraries]`) is not a match.
 */
export function catalogVersion(text: string, key: string): string | null {
  let inVersions = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    const table = /^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
    if (table !== null) {
      inVersions = table[1] === "versions";
      continue;
    }
    if (!inVersions) {
      continue;
    }
    const entry = /^["']?([A-Za-z0-9_.-]+)["']?\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (entry?.[1] === key) {
      return entry[2] ?? entry[3] ?? null;
    }
  }
  return null;
}

/** `26.3.build.273-stable` → 26.3, build 273; `1.21.4-R0.1-SNAPSHOT` → 1.21.4, no build. */
export function parsePaperVersion(value: string): { minecraft: string; build: number | null } {
  const minecraft = /^\d+(?:\.\d+)+/.exec(value)?.[0];
  if (minecraft === undefined) {
    fail(`"${value}" does not start with a Minecraft version.`);
  }
  const build = /\.build\.(\d+)/.exec(value)?.[1];
  return { minecraft, build: build === undefined ? null : Number(build) };
}

/** `Hugs-1.5.jar` → `Hugs`. */
export function pluginNameOfJar(file: string): string | null {
  return /^(.+?)-\d[^/]*\.jar$/.exec(file.split("/").pop() ?? file)?.[1] ?? null;
}

/** What a scenario must not inherit from the previous one: the data of the plugins and the players. */
function defaultReset(
  platform: "paper" | "velocity",
  jars: readonly string[],
  dependencies: readonly DependencySpec[],
): string[] {
  // The data folder is named by the plugin, not by its jar: read the descriptor, and only guess
  // from the file name when the jar does not say.
  const names = jars.flatMap((jar) => pluginDataName(jar, platform) ?? pluginNameOfJar(jar) ?? []);
  if (dependencies.includes("luckperms")) {
    names.push("LuckPerms");
  }
  return platform === "velocity"
    ? names.map((name) => `plugins/${name.toLowerCase()}`)
    : [...names.map((name) => `plugins/${name}`), "ops.json", "usercache.json"];
}

/** The jars that a Gradle build writes next to the plugin jar and that are not plugins. */
const NOT_A_PLUGIN = /-(?:sources|javadoc|tests)\.jar$/;

function expand(patterns: readonly string[], dir: string, what: string, skip?: RegExp): string[] {
  const files = patterns
    .flatMap((pattern) =>
      isAbsolute(pattern) ? [pattern] : globSync(pattern, { cwd: dir }).map((p) => resolve(dir, p)),
    )
    .filter((file) => skip === undefined || !skip.test(file));
  if (files.length === 0) {
    fail(
      `No ${what} matches ${patterns.map((p) => `"${p}"`).join(", ")} (relative to ${dir}). Did the build run?`,
    );
  }
  return [...new Set(files)].toSorted();
}

/** Loads and resolves `e2e.config.json`: versions, jar files and scenario files become concrete. */
export function loadConfig(
  file: string,
  /** `jars: false` skips the plugin jars: the static checks run before the plugin is built. */
  options: { jars?: boolean } = {},
): ResolvedConfig {
  const path = resolve(file);
  if (!existsSync(path)) {
    fail(`${path} does not exist. Run "paper-e2e init" to create it.`);
  }
  const dir = dirname(path);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  const raw = parseConfig(json);
  const platform = raw.platform ?? "paper";
  const fromCatalog = (value: string | { readonly fromCatalog: string }): string =>
    typeof value === "string" ? value : readCatalogValue(value.fromCatalog, dir);
  let version: { minecraft: string; build: number | null } = { minecraft: "", build: null };
  let velocity: string | null = null;
  if (platform === "paper") {
    const minecraft = raw.minecraft as string | { readonly fromCatalog: string };
    version =
      typeof minecraft === "string"
        ? { minecraft, build: null }
        : readCatalogVersion(minecraft.fromCatalog, dir);
  } else {
    velocity = fromCatalog(raw.velocity as string | { readonly fromCatalog: string });
    version = { minecraft: raw.backend?.minecraft ?? "", build: null };
  }
  const plugins =
    options.jars === false
      ? []
      : expand(raw.plugins ?? ["../build/libs/*.jar"], dir, "plugin jar", NOT_A_PLUGIN);
  const dependencies = raw.dependencies ?? [];
  return {
    dir,
    paperE2e: raw.paperE2e ?? null,
    platform,
    minecraft: version.minecraft,
    build: version.build,
    velocity,
    plugins,
    dependencies,
    reset: [...new Set([...defaultReset(platform, plugins, dependencies), ...(raw.reset ?? [])])],
    scenarios: expand(raw.scenarios ?? ["*.scenario.ts"], dir, "scenario file"),
    plan: resolve(dir, raw.plan ?? "../TESTING.md"),
    automate: raw.automate ?? ["BT", "OP"],
  };
}
