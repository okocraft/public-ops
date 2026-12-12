import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  ConfigError,
  loadConfig,
  parseConfig,
  parsePaperVersion,
  readCatalogVersion,
} from "./config.ts";

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "e2e-config-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

describe("parsePaperVersion", () => {
  it("reads the Minecraft version and the build", () => {
    assert.deepEqual(parsePaperVersion("26.3.build.273-stable"), { minecraft: "26.3", build: 273 });
    assert.deepEqual(parsePaperVersion("26.1.2.build.5-alpha"), { minecraft: "26.1.2", build: 5 });
    assert.deepEqual(parsePaperVersion("1.21.4-R0.1-SNAPSHOT"), {
      minecraft: "1.21.4",
      build: null,
    });
  });

  it("rejects what is not a version", () => {
    assert.throws(() => parsePaperVersion("latest"), ConfigError);
  });
});

describe("readCatalogVersion", () => {
  const catalog =
    '[versions]\njunit = "6.1.3"\npaper = "26.3.build.273-stable"\n\n[libraries]\npaper = { module = "x:y", version.ref = "paper" }\n';

  it("reads a key of [versions]", () => {
    const dir = project({ "gradle/libs.versions.toml": catalog });
    assert.deepEqual(readCatalogVersion("gradle/libs.versions.toml#paper", dir), {
      minecraft: "26.3",
      build: 273,
    });
  });

  it("does not read a key outside [versions]", () => {
    const dir = project({ "libs.toml": '[libraries]\npaper = "26.3"\n' });
    assert.throws(() => readCatalogVersion("libs.toml#paper", dir), /No version "paper"/);
  });

  it("explains a missing file", () => {
    assert.throws(() => readCatalogVersion("none.toml#paper", tmpdir()), /does not exist/);
  });
});

describe("parseConfig", () => {
  it("accepts the documented shape", () => {
    const config = parseConfig({
      minecraft: { fromCatalog: "../libs.versions.toml#paper" },
      plugins: ["../build/libs/*.jar"],
      dependencies: ["luckperms", { url: "https://example.com/a.jar", sha256: "a".repeat(64) }],
      reset: ["plugins/X"],
    });
    assert.equal(config.dependencies?.length, 2);
  });

  it("rejects unknown keys, so that a typo is not ignored", () => {
    assert.throws(() => parseConfig({ minecraft: "26.3", plugins: [], plugin: [] }), /Unknown key/);
  });

  it("requires a checksum for a downloaded dependency", () => {
    assert.throws(
      () =>
        parseConfig({ minecraft: "26.3", plugins: [], dependencies: [{ url: "https://x/a.jar" }] }),
      /sha256/,
    );
  });
});

describe("velocity configs", () => {
  it("need a backend", () => {
    assert.throws(
      () => parseConfig({ platform: "velocity", velocity: "4.3.1", plugins: [] }),
      /backend/,
    );
    assert.throws(
      () => parseConfig({ platform: "velocity", velocity: "4.3.1", backend: null, plugins: [] }),
      /backend/,
    );
  });
});

describe("parseConfig paperE2e", () => {
  it("accepts a version and rejects anything else", () => {
    assert.equal(parseConfig({ minecraft: "26.3", paperE2e: "0.2.0" }).paperE2e, "0.2.0");
    assert.equal(parseConfig({ minecraft: "26.3", paperE2e: "0.4.0-rc.1" }).paperE2e, "0.4.0-rc.1");
    assert.throws(() => parseConfig({ minecraft: "26.3", paperE2e: "latest" }), /paperE2e/);
    assert.throws(
      () => parseConfig({ minecraft: "26.3", paperE2e: "0.2.0; rm -rf /" }),
      /paperE2e/,
    );
  });
});

describe("loadConfig without jars", () => {
  it("does not need the plugin to be built", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({ minecraft: "26.3" }),
      "e2e/a.scenario.ts": "",
    });
    const config = loadConfig(join(dir, "e2e/e2e.config.json"), { jars: false });
    assert.deepEqual(config.plugins, []);
    assert.throws(() => loadConfig(join(dir, "e2e/e2e.config.json")), /No plugin jar/);
  });
});

describe("loadConfig", () => {
  it("defaults the jars and the data to reset from the build output", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({ minecraft: "26.3", dependencies: ["luckperms"] }),
      "e2e/a.scenario.ts": "",
      "build/libs/Plugin-1.0.jar": "",
    });
    const config = loadConfig(join(dir, "e2e/e2e.config.json"));
    assert.deepEqual(config.plugins, [join(dir, "build/libs/Plugin-1.0.jar")]);
    assert.deepEqual(config.reset, [
      "plugins/Plugin",
      "plugins/LuckPerms",
      "ops.json",
      "usercache.json",
    ]);
  });

  it("adds the configured reset paths to the defaults, with lower-case names on Velocity", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({
        platform: "velocity",
        velocity: "4.3.1",
        backend: { minecraft: "26.3" },
        reset: ["extra"],
      }),
      "e2e/a.scenario.ts": "",
      "build/libs/Plugin-1.0.jar": "",
    });
    const config = loadConfig(join(dir, "e2e/e2e.config.json"));
    assert.deepEqual(config.reset, ["plugins/plugin", "extra"]);
  });

  it("does not install the sources or javadoc jar of the plugin", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({
        minecraft: "26.3",
        plugins: ["../build/libs/*.jar"],
      }),
      "e2e/a.scenario.ts": "",
      "build/libs/Plugin-1.0.jar": "",
      "build/libs/Plugin-1.0-sources.jar": "",
      "build/libs/Plugin-1.0-javadoc.jar": "",
    });
    const config = loadConfig(join(dir, "e2e/e2e.config.json"));
    assert.deepEqual(config.plugins, [join(dir, "build/libs/Plugin-1.0.jar")]);
  });

  it("resolves globs relative to the config file", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({
        minecraft: "26.3",
        plugins: ["../build/libs/*.jar"],
      }),
      "e2e/op-001.scenario.ts": "",
      "build/libs/Plugin-1.0.jar": "",
    });
    const config = loadConfig(join(dir, "e2e/e2e.config.json"));
    assert.deepEqual(config.plugins, [join(dir, "build/libs/Plugin-1.0.jar")]);
    assert.deepEqual(config.scenarios, [join(dir, "e2e/op-001.scenario.ts")]);
  });

  it("says that the build has to run when no jar matches", () => {
    const dir = project({
      "e2e/e2e.config.json": JSON.stringify({
        minecraft: "26.3",
        plugins: ["../build/libs/*.jar"],
      }),
      "e2e/a.scenario.ts": "",
    });
    assert.throws(() => loadConfig(join(dir, "e2e/e2e.config.json")), /Did the build run/);
  });
});
