import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { catalogVersion, ConfigError, pluginNameOfJar } from "./config.ts";
import { PACKAGE_ROOT } from "./self-resolution.ts";

export function packageVersion(): string {
  return (
    JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { version: string }
  ).version;
}

/** The command that runs a release of this package, for the documentation and messages. */
export function launchCommand(version: string): string {
  return `npx --package https://github.com/okocraft/public-ops/releases/download/paper-e2e-v${version}/okocraft-paper-e2e-${version}.tgz paper-e2e`;
}

export interface InitOptions {
  /** The repository root. */
  readonly root: string;
  /** Folder of the E2E files, relative to the root (default `e2e`). */
  readonly dir: string;
  /** Explicit Minecraft version; by default the `paper` version of `gradle/libs.versions.toml`. */
  readonly minecraft?: string;
  /** Name of the plugin under test; by default taken from the jar in `build/libs`. */
  readonly pluginName?: string;
  /** `paper` (default) or `velocity`. */
  readonly platform?: "paper" | "velocity";
  /** velocity: the Paper version of the backend servers. */
  readonly backendMinecraft?: string;
}

export { pluginNameOfJar };

/**
 * The repository root that contains `start`: the nearest folder (going up) with a Gradle version
 * catalog, then with a Gradle settings file, then with `.git`. `init` can then run from `e2e/` or
 * any other subfolder. Returns `start` itself when nothing marks a root.
 */
export function findRepositoryRoot(start: string): string {
  const markers = [
    ["gradle/libs.versions.toml"],
    ["settings.gradle.kts", "settings.gradle"],
    [".git"],
  ];
  for (const names of markers) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (names.some((name) => existsSync(join(dir, name)))) {
        return dir;
      }
      if (dirname(dir) === dir) {
        break;
      }
    }
  }
  return resolve(start);
}

/**
 * Writes the E2E folder of a repository. Existing files are never overwritten. Returns what it
 * wrote, and the plan item that has to be added to TESTING.md when it has no `OP-000`.
 */
export function init(options: InitOptions): { written: string[]; planItem: string | null } {
  const dir = resolve(options.root, options.dir);
  const platform = options.platform ?? "paper";
  const catalog = join(options.root, "gradle", "libs.versions.toml");
  const hasCatalog = existsSync(catalog);
  const catalogText = hasCatalog ? readFileSync(catalog, "utf8") : "";
  if (
    platform === "paper" &&
    options.minecraft === undefined &&
    catalogVersion(catalogText, "paper") === null
  ) {
    throw new ConfigError(
      `No \`paper\` version in [versions] of ${catalog}${hasCatalog ? "" : ' (the file does not exist; run "paper-e2e init" in the repository root, the folder with gradle/)'}. Pass --minecraft <version> (for example 26.3).`,
    );
  }
  if (platform === "velocity") {
    if (options.backendMinecraft === undefined) {
      throw new ConfigError(
        "A velocity project needs the Paper version of its backends: pass --backend-minecraft <version> (for example 26.3).",
      );
    }
    if (catalogVersion(catalogText, "velocity") === null) {
      throw new ConfigError(`No \`velocity\` version in [versions] of ${catalog}.`);
    }
  }
  const libs = join(options.root, "build", "libs");
  const jar = existsSync(libs)
    ? readdirSync(libs).find((name) => pluginNameOfJar(name) !== null)
    : undefined;
  const pluginName =
    options.pluginName ?? (jar === undefined ? "MyPlugin" : (pluginNameOfJar(jar) ?? "MyPlugin"));

  const up = relative(dir, options.root) || ".";
  const versions =
    platform === "velocity"
      ? {
          platform: "velocity",
          velocity: { fromCatalog: `${up}/gradle/libs.versions.toml#velocity` },
          backend: { minecraft: options.backendMinecraft },
        }
      : {
          minecraft: options.minecraft ?? { fromCatalog: `${up}/gradle/libs.versions.toml#paper` },
        };
  const config = { ...versions, paperE2e: packageVersion() };
  const files: Record<string, string> = {
    "e2e.config.json": `${JSON.stringify(config, null, 2)}\n`,
    "op-000.scenario.ts":
      platform === "velocity" ? proxySmokeScenario(pluginName) : smokeScenario(pluginName),
  };
  const written: string[] = [];
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    if (!existsSync(target)) {
      writeFileSync(target, content);
      written.push(relative(options.root, target));
    }
  }
  const plan = join(options.root, "TESTING.md");
  const needsPlanItem = !existsSync(plan) || !/^###\s+OP-000\b/m.test(readFileSync(plan, "utf8"));
  return { written, planItem: needsPlanItem ? planItem(pluginName, platform) : null };
}

/**
 * The plan item of the smoke scenario. `init` never edits TESTING.md: the linter requires every
 * scenario to be an item of the plan, so the person (or agent) adds this one, with its `Covers:`.
 */
function planItem(pluginName: string, platform: "paper" | "velocity"): string {
  const joins = platform === "velocity" ? "joins through the proxy" : "can join";
  return `
### OP-000: ${pluginName} ${platform === "velocity" ? "loads" : "enables"} and a player ${joins}

Purpose:
Verify that the plugin ${platform === "velocity" ? "loads" : "enables"} on the current runtime and that a player ${joins}.

Pass criteria:
- The server log shows ${pluginName} ${platform === "velocity" ? "loaded" : "enabled"} once.
- No error appears in the server log.

`;
}

function smokeScenario(pluginName: string): string {
  return `import { scenario } from "@okocraft/paper-e2e";

/**
 * The baseline every plugin gets: it enables, and a player can join. The implicit
 * \`OP-000:server-errors\` check covers "no errors in the log". Replace this file with the planned
 * operations of TESTING.md: one \`<id>.scenario.ts\` per plan item.
 */
export default scenario({
  id: "OP-000",
  title: "${pluginName} enables and a player can join",
  bots: ["Alice"],
  async run(env, t) {
    const enabled = env.server.lines.filter((line) => line.includes("Enabling ${pluginName}"));
    t.check({
      key: "enabled",
      title: "${pluginName} is enabled",
      observed: { enableLines: enabled },
      expect: { "the plugin was enabled once": enabled.length === 1 },
    });
  },
});
`;
}

function proxySmokeScenario(pluginName: string): string {
  return `import { proxyScenario } from "@okocraft/paper-e2e";

/**
 * The baseline every proxy plugin gets: it loads, and a player can join through the proxy and ends
 * up on the first backend. The implicit \`OP-000:server-errors\` check covers "no errors in the log".
 * Replace this file with the planned operations of TESTING.md: one \`<id>.scenario.ts\` per plan item.
 */
export default proxyScenario({
  id: "OP-000",
  title: "${pluginName} loads and a player can join",
  bots: ["Alice"],
  async run(env, t) {
    const loaded = env.proxy.lines.filter(
      (line) => line.includes("Loaded plugin") && line.toLowerCase().includes("${pluginName.toLowerCase()}"),
    );
    const server = await env.serverOf("Alice");
    t.check({
      key: "joined",
      title: "${pluginName} is loaded, and Alice joins through the proxy",
      observed: { loadLines: loaded, aliceOn: server },
      expect: {
        "the plugin was loaded once": loaded.length === 1,
        "Alice is on the first backend": server === "lobby",
      },
    });
  },
});
`;
}
