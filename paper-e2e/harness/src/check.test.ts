import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

const CLEAN = `import { scenario } from "@okocraft/paper-e2e";

export default scenario({
  id: "OP-001",
  title: "A fixture scenario",
  async run(env, t) {
    const bots = Object.keys(env.bots).length;
    t.check({
      key: "reply",
      title: "The fixture replies",
      observed: { bots },
      expect: { "there are no bots": bots === 0 },
    });
  },
});
`;

/** A repository with a plan, an `e2e/` folder and the given scenario file. */
function repository(
  scenarioSource: string,
  plan = "### OP-001: The fixture\n\n**Covers:** CB-001\n",
): string {
  const root = mkdtempSync(join(tmpdir(), "e2e-check-"));
  mkdirSync(join(root, "e2e"));
  mkdirSync(join(root, "build", "libs"), { recursive: true });
  writeFileSync(join(root, "build", "libs", "Plugin-1.0.jar"), "");
  writeFileSync(join(root, "TESTING.md"), plan);
  writeFileSync(
    join(root, "e2e", "e2e.config.json"),
    JSON.stringify({ minecraft: "26.3", paperE2e: "0.0.0" }),
  );
  writeFileSync(join(root, "e2e", "op-001.scenario.ts"), scenarioSource);
  return root;
}

function check(root: string, ...args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [CLI, "check", ...args], {
    cwd: root,
    encoding: "utf8",
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("paper-e2e check", () => {
  it("passes a clean repository, and runs all four steps", () => {
    const { status, output } = check(repository(CLEAN));
    assert.equal(status, 0, output);
    for (const step of ["== format", "== lint", "== types", "== plan", "All checks passed."]) {
      assert.match(output, new RegExp(step));
    }
  });

  it("fails on formatting and --fix repairs it", () => {
    const root = repository(CLEAN.replace("  id:", "      id:"));
    const first = check(root);
    assert.notEqual(first.status, 0);
    assert.match(first.output, /Format issues found/);
    assert.equal(check(root, "--fix").status, 0);
    assert.equal(readFileSync(join(root, "e2e", "op-001.scenario.ts"), "utf8"), CLEAN);
  });

  it("fails on a lint rule of the package", () => {
    const { status, output } = check(repository(CLEAN.replace('key: "reply"', 'key: "Reply"')));
    assert.notEqual(status, 0);
    assert.match(output, /`key` must be a lower-case kebab-case/);
  });

  it("fails on a type error", () => {
    const { status, output } = check(repository(CLEAN.replace("bots === 0", 'bots === "0"')));
    assert.notEqual(status, 0);
    assert.match(output, /error TS2367/);
  });

  it("fails when a plan item has no scenario, and still runs the other steps", () => {
    const { status, output } = check(
      repository(CLEAN, "### OP-001: The fixture\n\n### BT-002: Missing\n"),
    );
    assert.notEqual(status, 0);
    assert.match(output, /BT-002 \(.*TESTING\.md:3\) has no scenario/);
    assert.match(output, /== format[\s\S]*== lint[\s\S]*== types[\s\S]*== plan/);
  });

  it("fails when the scenario is not an item of the plan", () => {
    const { status, output } = check(repository(CLEAN, "### OP-002: Another\n"));
    assert.notEqual(status, 0);
    assert.match(output, /OP-001 is not a plan item/);
  });
});
