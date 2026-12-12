import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "./config.ts";
import { init, pluginNameOfJar } from "./init.ts";

function repository(catalog: string): string {
  const root = mkdtempSync(join(tmpdir(), "e2e-init-"));
  mkdirSync(join(root, "gradle"), { recursive: true });
  writeFileSync(join(root, "gradle", "libs.versions.toml"), catalog);
  mkdirSync(join(root, "build", "libs"), { recursive: true });
  writeFileSync(join(root, "build", "libs", "Hugs-1.5.jar"), "");
  return root;
}

describe("pluginNameOfJar", () => {
  it("takes the name before the version", () => {
    assert.equal(pluginNameOfJar("Hugs-1.5.jar"), "Hugs");
    assert.equal(pluginNameOfJar("Server-Connector-2.1-SNAPSHOT.jar"), "Server-Connector");
    assert.equal(pluginNameOfJar("notes.txt"), null);
  });
});

describe("init", () => {
  it("writes a config that loads, for a Paper plugin", () => {
    const root = repository('[versions]\npaper = "26.3.build.273-stable"\n');
    const { written } = init({ root, dir: "e2e" });
    assert.ok(written.includes(join("e2e", "e2e.config.json")));
    const config = loadConfig(join(root, "e2e", "e2e.config.json"));
    assert.equal(config.minecraft, "26.3");
    assert.equal(config.build, 273);
    assert.deepEqual(config.plugins, [join(root, "build", "libs", "Hugs-1.5.jar")]);
    assert.match(config.paperE2e ?? "", /^\d+\.\d+\.\d+$/);
    assert.deepEqual(written.toSorted(), [
      join("e2e", "e2e.config.json"),
      join("e2e", "op-000.scenario.ts"),
    ]);
    assert.match(readFileSync(join(root, "e2e", "op-000.scenario.ts"), "utf8"), /Enabling Hugs/);
  });

  it("writes a config that loads, for a Velocity plugin", () => {
    const root = repository('[versions]\nvelocity = "4.3.1"\n');
    init({ root, dir: "e2e", platform: "velocity", backendMinecraft: "26.3" });
    const config = loadConfig(join(root, "e2e", "e2e.config.json"));
    assert.equal(config.platform, "velocity");
    assert.equal(config.velocity, "4.3.1");
    assert.equal(config.minecraft, "26.3");
  });

  it("hands back the plan item of the smoke scenario, and never edits the plan", () => {
    const root = repository('[versions]\npaper = "26.3.build.273-stable"\n');
    writeFileSync(join(root, "TESTING.md"), "### CB-001: A behavior\n");
    const { written, planItem } = init({ root, dir: "e2e" });
    assert.match(planItem ?? "", /^\n### OP-000: Hugs enables/);
    assert.ok(!written.some((file) => file.startsWith("TESTING.md")));
    assert.equal(readFileSync(join(root, "TESTING.md"), "utf8"), "### CB-001: A behavior\n");
    writeFileSync(join(root, "TESTING.md"), "### OP-000: Already there\n");
    assert.equal(init({ root, dir: "e2e" }).planItem, null);
  });

  it("never overwrites a file", () => {
    const root = repository('[versions]\npaper = "26.3.build.273-stable"\n');
    init({ root, dir: "e2e" });
    writeFileSync(join(root, "e2e", "e2e.config.json"), "{}");
    assert.deepEqual(init({ root, dir: "e2e" }).written, []);
    assert.equal(readFileSync(join(root, "e2e", "e2e.config.json"), "utf8"), "{}");
  });

  it("asks for the Minecraft version when the catalog has none", () => {
    const root = repository("[versions]\n");
    assert.throws(() => init({ root, dir: "e2e" }), /--minecraft/);
  });

  it("asks for the backend version of a proxy", () => {
    const root = repository('[versions]\nvelocity = "4.3.1"\n');
    assert.throws(() => init({ root, dir: "e2e", platform: "velocity" }), /--backend-minecraft/);
  });
});
