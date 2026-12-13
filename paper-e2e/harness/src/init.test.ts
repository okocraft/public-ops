import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "./config.ts";
import { findRepositoryRoot, init, pluginNameOfJar } from "./init.ts";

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

describe("init catalogs", () => {
  const layouts: Record<string, string> = {
    "a blank line after [versions]":
      '[versions]\n\npaper = "26.3.build.273-stable"\n\n[libraries]\npaper-api = { module = "io.papermc.paper:paper-api", version.ref = "paper" }\n',
    "comments and indentation": '[versions]\n# libraries\n  paper = "26.3.build.273-stable"\n',
    "CRLF line ends": '[versions]\r\n\r\npaper = "26.3.build.273-stable"\r\n',
    "a byte order mark": '\uFEFF[versions]\npaper = "26.3.build.273-stable"\n',
    "single quotes": "[versions]\npaper = '26.3.build.273-stable'\n",
    "no spaces around the equals sign": '[versions]\npaper="26.3.build.273-stable"\n',
  };
  for (const [name, catalog] of Object.entries(layouts)) {
    it(`finds the paper version with ${name}`, () => {
      const root = repository(catalog);
      init({ root, dir: "e2e" });
      assert.equal(loadConfig(join(root, "e2e", "e2e.config.json")).minecraft, "26.3");
    });
  }

  it("does not take a paper entry of another table, and names the file it read", () => {
    const root = repository('[versions]\nother = "1"\n[libraries]\npaper = "26.3"\n');
    assert.throws(
      () => init({ root, dir: "e2e" }),
      (error: Error) => error.message.includes(join(root, "gradle", "libs.versions.toml")),
    );
  });

  it("says where to run it when the catalog does not exist", () => {
    const root = mkdtempSync(join(tmpdir(), "e2e-init-"));
    assert.throws(() => init({ root, dir: "e2e" }), /repository root/);
  });
});

describe("findRepositoryRoot", () => {
  it("walks up from e2e/ to the folder with the version catalog", () => {
    const root = repository('[versions]\npaper = "26.3"\n');
    mkdirSync(join(root, "e2e", "deeper"), { recursive: true });
    assert.equal(findRepositoryRoot(join(root, "e2e")), root);
    assert.equal(findRepositoryRoot(join(root, "e2e", "deeper")), root);
    assert.equal(findRepositoryRoot(root), root);
  });

  it("falls back to a Gradle settings file, then to .git, then to the start folder", () => {
    const withSettings = mkdtempSync(join(tmpdir(), "e2e-root-"));
    writeFileSync(join(withSettings, "settings.gradle.kts"), "");
    mkdirSync(join(withSettings, "e2e"));
    assert.equal(findRepositoryRoot(join(withSettings, "e2e")), withSettings);

    const withGit = mkdtempSync(join(tmpdir(), "e2e-root-"));
    mkdirSync(join(withGit, ".git"));
    mkdirSync(join(withGit, "e2e"));
    assert.equal(findRepositoryRoot(join(withGit, "e2e")), withGit);
  });
});
