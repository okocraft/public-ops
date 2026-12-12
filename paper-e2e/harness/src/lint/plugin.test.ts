import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

function lint(file: string): { status: number | null; output: string } {
  const base = JSON.parse(
    spawnSync("cat", [join(root, "lint", "oxlintrc.base.json")], { encoding: "utf8" }).stdout,
  ) as Record<string, unknown>;
  const config = join(mkdtempSync(join(tmpdir(), "e2e-lint-")), "oxlintrc.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...base,
      jsPlugins: [join(here, "plugin.ts")],
      settings: { paperE2e: { plan: join(here, "fixtures", "TESTING.md") } },
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules", "oxlint", "bin", "oxlint"),
      "-c",
      config,
      "--disable-nested-config",
      join(here, "fixtures", file),
    ],
    { encoding: "utf8" },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("the scenario lint rules", () => {
  it("accept a scenario that follows them", () => {
    const { status, output } = lint("op-001.scenario.ts");
    assert.equal(status, 0, output);
  });

  it("report every violation of a scenario that breaks them", () => {
    const { status, output } = lint("op-002.scenario.ts");
    assert.notEqual(status, 0);
    for (const expected of [
      /Do not import `sleep`/,
      /Do not call sleep/,
      /must be named op-009\.scenario\.ts/,
      /OP-009 is not a plan item/,
      /`await` it/,
      /\.errors|already checks the server log/,
      /rendered for you/,
      /must not repeat the scenario id/,
      /`expect` must be an object literal/,
      /ZZ-999 is not an item/,
      /Name this duration as a constant/,
      /Do not catch errors/,
      /The control "missing-control" is not a check of this file/,
    ]) {
      assert.match(output, expected);
    }
  });
});
