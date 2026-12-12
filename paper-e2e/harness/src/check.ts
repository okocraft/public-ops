import { spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ResolvedConfig } from "./config.ts";
import { loadPlan } from "./plan.ts";
import { ensureWorkDir } from "./project.ts";
import { PACKAGE_ROOT } from "./self-resolution.ts";
import { typecheck } from "./typecheck.ts";

const require = createRequire(import.meta.url);

function binOf(name: string): string {
  return join(dirname(require.resolve(`${name}/package.json`)), "bin", name);
}

function run(label: string, args: readonly string[]): boolean {
  console.log(`\n== ${label}`);
  const status = spawnSync(process.execPath, args, { stdio: "inherit" }).status;
  return status === 0;
}

/**
 * The static checks of a repository's `e2e/` folder: formatting, lint (the packaged rules, plus the
 * scenario rules that need the test plan), types, and whether every plan item that should be
 * automated has a scenario. Always runs every step; the result is the exit code.
 */
export async function check(config: ResolvedConfig, fix: boolean): Promise<number> {
  const files = globSync("*.ts", { cwd: config.dir }).map((name) => resolve(config.dir, name));
  const oxlintConfig = join(ensureWorkDir(config.dir), "oxlintrc.json");
  const base = JSON.parse(
    readFileSync(join(PACKAGE_ROOT, "lint", "oxlintrc.base.json"), "utf8"),
  ) as Record<string, unknown>;
  writeFileSync(
    oxlintConfig,
    `${JSON.stringify(
      {
        ...base,
        jsPlugins: [join(PACKAGE_ROOT, "dist", "lint", "plugin.js")],
        settings: { paperE2e: { plan: config.plan } },
      },
      null,
      2,
    )}\n`,
  );
  const results = [
    run("format", [
      binOf("oxfmt"),
      fix ? "--write" : "--check",
      "-c",
      join(PACKAGE_ROOT, "lint", "oxfmtrc.json"),
      "--disable-nested-config",
      ...files,
    ]),
    run("lint", [
      binOf("oxlint"),
      "-c",
      oxlintConfig,
      "--deny-warnings",
      "--disable-nested-config",
      ...(fix ? ["--fix"] : []),
      ...files,
    ]),
    (console.log("\n== types"), typecheck(config) === 0),
    await checkPlan(config),
  ];
  const ok = results.every(Boolean);
  console.log(ok ? "\nAll checks passed." : "\nSome checks failed.");
  return ok ? 0 : 1;
}

/** Every plan item of an automated prefix has exactly one scenario. */
async function checkPlan(config: ResolvedConfig): Promise<boolean> {
  console.log("\n== plan");
  const plan = loadPlan(config.plan);
  if (plan === null) {
    console.log(`No plan at ${config.plan}; skipped.`);
    return true;
  }
  const owners = new Map<string, string[]>();
  for (const file of config.scenarios) {
    const loaded = (await import(pathToFileURL(file).href)) as {
      default?: { id?: string } | readonly { id?: string }[];
    };
    for (const definition of [loaded.default ?? []].flat()) {
      const id = definition.id ?? "?";
      owners.set(id, [...(owners.get(id) ?? []), file]);
    }
  }
  const problems: string[] = [];
  for (const [id, item] of plan) {
    const prefix = id.split("-")[0] ?? "";
    if (config.automate.includes(prefix) && !owners.has(id)) {
      problems.push(
        `${id} (${config.plan}:${item.line}) has no scenario. Add ${id.toLowerCase()}.scenario.ts, or move it out of the automated prefixes ("automate" in e2e.config.json).`,
      );
    }
  }
  for (const [id, files] of owners) {
    if (files.length > 1) {
      problems.push(`${id} is defined ${files.length} times: ${files.join(", ")}.`);
    }
  }
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length === 0) {
    console.log("Every automated plan item has a scenario.");
  }
  return problems.length === 0;
}
