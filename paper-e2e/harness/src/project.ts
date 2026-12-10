import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chooseClientVersion } from "./bot.ts";
import type { ResolvedConfig } from "./config.ts";
import {
  downloadHangarPlugin,
  downloadLuckPerms,
  downloadPaper,
  downloadVerified,
  paperBuildId,
} from "./download.ts";
import { runScenarios } from "./runner.ts";
import type { Scenario } from "./scenario.ts";

export interface RunOptions {
  readonly java: string;
  /** Report directory; default `<config dir>/.e2e/report`. */
  readonly out?: string;
  readonly only: readonly string[];
  readonly parallel: number;
  readonly basePort: number;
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

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The helper plugin jar shipped with this package (or the one `PAPER_E2E_HELPER_JAR` names). */
export function helperJar(): string {
  const file =
    process.env["PAPER_E2E_HELPER_JAR"] ?? join(PACKAGE_ROOT, "helpers", "paper-e2e-helper.jar");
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

function tryRun(file: string, args: string[], cwd?: string): string {
  try {
    return execFileSync(file, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...(cwd === undefined ? {} : { cwd }),
    }).trim();
  } catch {
    return "unknown";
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
  const root = join(config.dir, ".e2e");
  const serverDir = join(root, "server");
  const cache = join(root, "cache");
  const marker = join(serverDir, ".e2e-paper");
  mkdirSync(cache, { recursive: true });

  let build: number;
  try {
    build = await paperBuildId(config.minecraft, config.build);
  } catch (error) {
    const known = existsSync(marker) ? Number(readFileSync(marker, "utf8").split(" ")[1]) : null;
    if (known === null || (config.build !== null && known !== config.build)) {
      throw error;
    }
    console.warn(
      `Could not reach the Paper API (${(error as Error).message}); using the cached build ${known}.`,
    );
    build = known;
  }
  const wanted = `${config.minecraft} ${build}`;
  if (refresh || !existsSync(marker) || readFileSync(marker, "utf8") !== wanted) {
    rmSync(serverDir, { recursive: true, force: true });
    if (refresh) {
      rmSync(cache, { recursive: true, force: true });
      mkdirSync(cache, { recursive: true });
    }
    console.log(`Downloading Paper ${config.minecraft} build ${build}...`);
    await downloadPaper(config.minecraft, serverDir, build);
    writeFileSync(marker, wanted);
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
      const cached = readdirSync(cache).find((name) => name.startsWith(`${slug}-`));
      install(
        "protocol translation",
        cached === undefined ? await cacheHangar(slug, cache) : join(cache, cached),
      );
    }
  }
  install("helper", helperJar());
  for (const dependency of config.dependencies) {
    if (dependency === "luckperms") {
      const cached = readdirSync(cache).find((name) => /^LuckPerms-Bukkit/i.test(name));
      install(
        "dependency",
        cached === undefined ? await cacheLuckPerms(cache) : join(cache, cached),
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

async function cacheLuckPerms(cache: string): Promise<string> {
  const scratch = join(cache, ".luckperms");
  const file = await downloadLuckPerms(scratch);
  const target = join(cache, basename(file));
  copyFileSync(file, target);
  rmSync(scratch, { recursive: true, force: true });
  return target;
}

async function loadScenarios(files: readonly string[]): Promise<Scenario[]> {
  const scenarios: Scenario[] = [];
  for (const file of files) {
    const loaded = (await import(resolve(file))) as { default?: Scenario | readonly Scenario[] };
    if (loaded.default === undefined) {
      throw new Error(`${file} has no default export. Use: export default defineScenario({ ... })`);
    }
    scenarios.push(
      ...(Array.isArray(loaded.default) ? loaded.default : [loaded.default as Scenario]),
    );
  }
  const seen = new Set<string>();
  for (const scenario of scenarios) {
    if (seen.has(scenario.id)) {
      throw new Error(`Two scenarios have the id ${scenario.id}.`);
    }
    seen.add(scenario.id);
  }
  return scenarios;
}

/** Runs the project's scenarios and writes `report.md` and `results.json`. Returns the exit code. */
export async function runProject(config: ResolvedConfig, options: RunOptions): Promise<number> {
  const prepared = await prepareServer(config, options.refresh, options.control ?? false);
  const all = await loadScenarios(config.scenarios);
  const unknown = options.only.filter((id) => !all.some((s) => s.id === id));
  const selected = options.only.length === 0 ? all : all.filter((s) => options.only.includes(s.id));
  if (unknown.length > 0 || selected.length === 0) {
    throw new Error(
      `No scenario matches --only ${unknown.join(", ")}. Known: ${all.map((s) => s.id).join(", ")}`,
    );
  }

  const out = resolve(options.out ?? join(config.dir, ".e2e", "report"));
  const recorder = await runScenarios(selected, {
    parallel: options.parallel,
    basePort: options.basePort,
    cds: options.cds,
    env: {
      server: { dir: prepared.dir, java: options.java },
      clientVersion: prepared.clientVersion,
      resetPaths: ["plugins/E2EHelper", ...config.reset],
      ...(options.recordPackets === undefined ? {} : { recordPackets: options.recordPackets }),
    },
    logDir: join(out, "logs"),
  });

  const commit = tryRun("git", ["rev-parse", "HEAD"], config.dir);
  const dirty =
    tryRun("git", ["status", "--porcelain"], config.dir) !== "" ? " (uncommitted changes)" : "";
  const header = [
    ...(options.control === true
      ? [
          "**CONTROL RUN: the plugin under test is not installed.** Checks of the plugin's behavior are expected to FAIL here; that shows they can.",
          "",
        ]
      : []),
    `- Commit: ${commit}${dirty}`,
    `- Paper: ${config.minecraft} build ${prepared.paperBuild}`,
    `- Java: ${tryRun(options.java, ["-version"]).split("\n")[0] ?? "unknown"}`,
    `- Client protocol: ${prepared.clientVersion}${prepared.needsTranslation ? " (translated by ViaVersion/ViaBackwards: client-side display may differ from a native client)" : " (native)"}`,
    "- Installed jars:",
    ...prepared.installed.map(
      (jar) => `  - ${jar.role}: ${jar.name} (sha256 ${jar.sha256.slice(0, 12)})`,
    ),
    "",
  ].join("\n");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), `${header}\n${recorder.toMarkdown()}\n`);
  writeFileSync(join(out, "results.json"), JSON.stringify(recorder.results, null, 2));
  console.log(`${header}\n${recorder.toMarkdown()}`);
  console.log(`Report: ${join(out, "report.md")}`);
  return recorder.summary().FAIL > 0 ? 1 : 0;
}
