#!/usr/bin/env node
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { check } from "./check.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { findRepositoryRoot, init, launchCommand, packageVersion } from "./init.ts";
import { runProject } from "./project.ts";
import { resolveOwnPackage } from "./self-resolution.ts";
import { typecheck } from "./typecheck.ts";

const USAGE = `Usage:
  paper-e2e init [--dir e2e] [--platform paper|velocity] [--minecraft <version>] [--backend-minecraft <version>] [--plugin-name <name>]
      Creates the E2E folder of the repository (the nearest parent folder with gradle/libs.versions.toml, so it can run from e2e/ too; never overwrites a file).
  paper-e2e typecheck [--config <e2e.config.json>]
      Type-checks the scenarios with the TypeScript the package ships.
  paper-e2e check [--config <e2e.config.json>] [--fix]
      Format check, lint (with the scenario rules), types and the plan. --fix formats and fixes.
  paper-e2e run [--config <e2e.config.json>] [--only <id>]... [--parallel <n>] [--java <path>] [options]
      Prepares the server (Paper, helper plugin, dependencies, your jars), runs the scenarios on a
      fresh server each, and writes the report. Exit code 1 when a check fails.

Options of run:
  --config <file>        default: e2e/e2e.config.json, then e2e.config.json
  --only <id>            run just this scenario (repeatable), to re-run after a fix; a skipped scenario named here runs too (not counted)
  --include-skipped      also run the skipped scenarios (skip: "reason") for investigation; their results are reported but never count
  --parallel <n>         scenarios at the same time, each on its own server copy and port (default 1)
  --java <path>          java executable (default: $JAVA_HOME/bin/java, then java)
  --out <dir>            report directory (default <e2e dir>/.e2e/report)
  --base-port <port>     fixed port of the first server (default: every scenario gets a free port, so runs never clash)
  --record-packets <re>  packet names every bot records, e.g. 'world_particles|sound_effect'
  --no-cds               skip the class-data-sharing archive that shortens server starts
  --refresh              download Paper and the plugins again
  --control              control run: do not install the plugin under test (its checks should FAIL)

Behind a proxy, set NODE_USE_ENV_PROXY=1 so that downloads use HTTPS_PROXY.`;

function javaExecutable(): string {
  const home = process.env["JAVA_HOME"];
  return home !== undefined && existsSync(resolve(home, "bin", "java"))
    ? resolve(home, "bin", "java")
    : "java";
}

function platformOf(value: string): "paper" | "velocity" {
  if (value !== "paper" && value !== "velocity") {
    throw new ConfigError(`--platform must be "paper" or "velocity", got "${value}".`);
  }
  return value;
}

function positiveInteger(value: string, option: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new ConfigError(`${option} must be a positive integer, got "${value}".`);
  }
  return number;
}

function defaultConfigFile(): string {
  const file = ["e2e/e2e.config.json", "e2e.config.json"].find((candidate) =>
    existsSync(candidate),
  );
  if (file === undefined) {
    throw new ConfigError('No e2e.config.json. Run "paper-e2e init" first.');
  }
  return file;
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string" },
      dir: { type: "string", default: "e2e" },
      minecraft: { type: "string" },
      "plugin-name": { type: "string" },
      platform: { type: "string", default: "paper" },
      "backend-minecraft": { type: "string" },
      java: { type: "string" },
      out: { type: "string" },
      only: { type: "string", multiple: true, default: [] },
      parallel: { type: "string", default: "1" },
      "base-port": { type: "string" },
      "record-packets": { type: "string" },
      "no-cds": { type: "boolean", default: false },
      refresh: { type: "boolean", default: false },
      control: { type: "boolean", default: false },
      "include-skipped": { type: "boolean", default: false },
      fix: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (command === "init") {
    const root = findRepositoryRoot(process.cwd());
    if (root !== process.cwd()) {
      console.log(`Repository root: ${root}`);
    }
    const { written, planItem } = init({
      root,
      dir: values.dir,
      ...(values.minecraft === undefined ? {} : { minecraft: values.minecraft }),
      ...(values["plugin-name"] === undefined ? {} : { pluginName: values["plugin-name"] }),
      platform: platformOf(values.platform),
      ...(values["backend-minecraft"] === undefined
        ? {}
        : { backendMinecraft: values["backend-minecraft"] }),
    });
    if (planItem !== null) {
      console.log(
        `\nAdd this plan item to TESTING.md (the linter requires every scenario to be a plan item), and the Covers: it exercises:\n${planItem}`,
      );
    }
    console.log(
      written.length === 0
        ? "Nothing to write: the files exist."
        : `Wrote:\n${written.map((f) => `  ${f}`).join("\n")}`,
    );
    console.log(`Next: build the plugin, then: ${launchCommand(packageVersion())} run`);
    return 0;
  }
  if (command === "typecheck") {
    return typecheck(loadConfig(values.config ?? defaultConfigFile(), { jars: false }));
  }
  if (command === "check") {
    return await check(
      loadConfig(values.config ?? defaultConfigFile(), { jars: false }),
      values.fix,
    );
  }
  if (command === "run") {
    const configFile = values.config ?? defaultConfigFile();
    const config = loadConfig(configFile);
    if (config.paperE2e !== null && config.paperE2e !== packageVersion()) {
      console.warn(
        `Warning: the config asks for paper-e2e ${config.paperE2e}, but this is ${packageVersion()}. Run it with: ${launchCommand(config.paperE2e)} run`,
      );
    }
    return await runProject(config, {
      java: values.java ?? javaExecutable(),
      only: values.only,
      parallel: positiveInteger(values.parallel, "--parallel"),
      basePort:
        values["base-port"] === undefined
          ? undefined
          : positiveInteger(values["base-port"], "--base-port"),
      cds: !values["no-cds"],
      refresh: values.refresh,
      control: values.control,
      includeSkipped: values["include-skipped"],
      ...(values.out === undefined ? {} : { out: values.out }),
      ...(values["record-packets"] === undefined
        ? {}
        : { recordPackets: new RegExp(values["record-packets"], "i") }),
    });
  }
  console.error(USAGE);
  return 2;
}

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error(`paper-e2e needs Node.js 24 or newer; this is ${process.versions.node}.`);
  process.exit(2);
}
resolveOwnPackage();

try {
  process.exit(await main());
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`Config error: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
