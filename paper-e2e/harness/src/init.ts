import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function packageVersion(): string {
  return (
    JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { version: string }
  ).version;
}

/** Where a release of this package is published (see `.github/workflows/paper-e2e-release.yml`). */
export function releaseUrl(version: string): string {
  return `https://github.com/okocraft/public-ops/releases/download/paper-e2e-v${version}/okocraft-paper-e2e-${version}.tgz`;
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
}

/** `Hugs-1.5.jar` → `Hugs`. */
export function pluginNameOfJar(file: string): string | null {
  return /^(.+?)-\d[^/]*\.jar$/.exec(file)?.[1] ?? null;
}

/** Writes the E2E folder of a repository. Existing files are never overwritten. Returns what it wrote. */
export function init(options: InitOptions): string[] {
  const dir = resolve(options.root, options.dir);
  const catalog = join(options.root, "gradle", "libs.versions.toml");
  const hasPaperEntry = existsSync(catalog) && /^paper\s*=/m.test(readFileSync(catalog, "utf8"));
  if (options.minecraft === undefined && !hasPaperEntry) {
    throw new Error(
      "No `paper` version in gradle/libs.versions.toml. Pass --minecraft <version> (for example 26.3).",
    );
  }
  const libs = join(options.root, "build", "libs");
  const jar = existsSync(libs)
    ? readdirSync(libs).find((name) => pluginNameOfJar(name) !== null)
    : undefined;
  const pluginName =
    options.pluginName ?? (jar === undefined ? "MyPlugin" : (pluginNameOfJar(jar) ?? "MyPlugin"));

  const up = relative(dir, options.root) || ".";
  const config = {
    minecraft: options.minecraft ?? { fromCatalog: `${up}/gradle/libs.versions.toml#paper` },
    plugins: [`${up}/build/libs/${pluginName}-*.jar`],
    dependencies: [],
    reset: [`plugins/${pluginName}`, "ops.json", "usercache.json"],
  };
  const files: Record<string, string> = {
    "e2e.config.json": `${JSON.stringify(config, null, 2)}\n`,
    "package.json": `${JSON.stringify(
      {
        name: "e2e",
        private: true,
        type: "module",
        scripts: { e2e: "paper-e2e run", typecheck: "tsc" },
        devDependencies: {
          "@okocraft/paper-e2e": releaseUrl(packageVersion()),
          "@types/node": "26",
          typescript: "7",
        },
        engines: { node: ">=24" },
      },
      null,
      2,
    )}\n`,
    "tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          target: "es2024",
          module: "nodenext",
          moduleResolution: "nodenext",
          types: ["node"],
          noEmit: true,
          allowImportingTsExtensions: true,
          erasableSyntaxOnly: true,
          verbatimModuleSyntax: true,
          strict: true,
          skipLibCheck: true,
        },
        include: ["*.ts"],
      },
      null,
      2,
    )}\n`,
    ".gitignore": "node_modules/\n.e2e/\n",
    "op-000-smoke.scenario.ts": smokeScenario(pluginName),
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
  return written;
}

function smokeScenario(pluginName: string): string {
  return `import { defineScenario } from "@okocraft/paper-e2e";

/**
 * The baseline every plugin gets: it enables without errors, and a player can join.
 * Replace it with the planned operations of TESTING.md (one file per \`OP-xxx\`).
 */
export default defineScenario({
  id: "OP-000",
  title: "${pluginName} enables without errors and a player can join",
  bots: ["Alice"],
  async run(env, recorder) {
    const enabled = env.server.lines.filter((line) => line.includes("Enabling ${pluginName}"));
    recorder.check(
      "OP-000:enable",
      "${pluginName} is enabled",
      enabled.length === 1,
      \`log lines: \${JSON.stringify(enabled)}\`,
    );
    const errors = env.server.errors();
    recorder.check(
      "OP-000:errors",
      "The server log has no errors",
      errors.length === 0,
      errors.length === 0 ? "no ERROR/FATAL lines" : errors.join("\\n"),
    );
  },
});
`;
}
