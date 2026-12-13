import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The compiled plugin: what the package ships, not the TypeScript source. */
const PLUGIN = join(root, "dist", "lint", "plugin.js");
const PLAN = "### CB-001: A behavior\n\n### OP-001: An operation\n\n**Covers:** CB-001\n";

/** Runs oxlint with exactly one paper-e2e rule on a scenario file; returns its exit status and output. */
function lint(
  rule: string,
  file: string,
  source: string,
): { status: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "e2e-lint-"));
  mkdirSync(join(dir, "e2e"));
  writeFileSync(join(dir, "TESTING.md"), PLAN);
  writeFileSync(join(dir, "e2e", file), source);
  const config = join(dir, "oxlintrc.json");
  writeFileSync(
    config,
    JSON.stringify({
      categories: { correctness: "off" },
      jsPlugins: [PLUGIN],
      rules: { [`paper-e2e/${rule}`]: "error" },
      settings: { paperE2e: { plan: join(dir, "TESTING.md") } },
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules", "oxlint", "bin", "oxlint"),
      "-c",
      config,
      "--disable-nested-config",
      join(dir, "e2e", file),
    ],
    { encoding: "utf8" },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** A scenario whose run body is `body`, in the file `op-001.scenario.ts`. */
function scenario(body: string, header = ""): string {
  return `import { scenario } from "@okocraft/paper-e2e";\n${header}\nexport default scenario({\n  id: "OP-001",\n  title: "t",\n  async run(env, t) {\n${body}\n  },\n});\n`;
}

const CHECK = `t.check({ key: "reply", title: "x", observed: { a: 1 }, expect: { "ok": true } });`;

interface Case {
  readonly rule: string;
  /** A source that must pass. */
  readonly good: string;
  /** A source that must fail with `message`, on this rule alone. */
  readonly bad: string;
  readonly message: RegExp;
  /** The file name of the bad source (default `op-001.scenario.ts`); the good one always uses that. */
  readonly file?: string;
}

const cases: readonly Case[] = [
  {
    rule: "scenario-id",
    good: scenario(CHECK),
    bad: scenario(CHECK).replace('"OP-001"', '"OP-009"'),
    message: /OP-009 is not a plan item/,
  },
  {
    rule: "scenario-id",
    good: scenario(CHECK),
    bad: scenario(CHECK),
    file: "other.scenario.ts",
    message: /must be named op-001\.scenario\.ts/,
  },
  {
    rule: "scenario-id",
    good: scenario(CHECK),
    bad: scenario(CHECK),
    file: "op-001-extra.ts",
    message: /must be named op-001\.scenario\.ts/,
  },
  {
    rule: "skip-reason",
    good: scenario(CHECK).replace(
      'title: "t",',
      'title: "t",\n  skip: "Owner decides: is the double hug a bug?",',
    ),
    bad: scenario(CHECK).replace('title: "t",', 'title: "t",\n  skip: "  ",'),
    message: /`skip` must be a non-empty string literal/,
  },
  {
    rule: "skip-reason",
    good: scenario(CHECK),
    bad: scenario(CHECK).replace('title: "t",', 'title: "t",\n  skip: REASON,'),
    message: /`skip` must be a non-empty string literal/,
  },
  {
    rule: "scenario-export",
    good: scenario(CHECK),
    bad: "export const x = 1;\n",
    message: /must `export default scenario/,
  },
  {
    rule: "scenario-export",
    good: scenario(CHECK),
    bad: "export default { id: 'OP-001' };\n",
    message: /Export the scenario as/,
  },
  {
    rule: "no-sleep",
    good: scenario(CHECK),
    bad: scenario(`await sleep(500);\n${CHECK}`, 'import { sleep } from "@okocraft/paper-e2e";'),
    message: /Do not import `sleep`/,
  },
  {
    rule: "no-sleep",
    good: scenario(CHECK),
    bad: scenario(`await setTimeout(() => {}, 1);\n${CHECK}`),
    message: /Do not call setTimeout/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.settle();\n${CHECK}`),
    bad: scenario(`env.settle();\n${CHECK}`),
    message: /`settle` returns a promise/,
  },
  {
    rule: "check-shape",
    good: scenario(CHECK),
    bad: scenario(CHECK.replace('key: "reply"', 'key: "Reply"')),
    message: /`key` must be a lower-case kebab-case/,
  },
  {
    rule: "check-shape",
    good: scenario(CHECK),
    bad: scenario(CHECK.replace('key: "reply"', 'key: "op-001-reply"')),
    message: /must not repeat the scenario id/,
  },
  {
    rule: "check-shape",
    good: scenario(CHECK),
    bad: scenario(`${CHECK}\n${CHECK}`),
    message: /used twice/,
  },
  {
    rule: "check-shape",
    good: scenario(CHECK),
    bad: scenario(CHECK.replace('expect: { "ok": true }', "expect: {}")),
    message: /`expect` must be an object literal of named expectations/,
  },
  {
    rule: "check-shape",
    good: scenario(CHECK),
    bad: scenario(CHECK.replace('title: "x"', "title: `x`+1")),
    message: /`title` must be a string literal/,
  },
  {
    rule: "check-shape",
    good: scenario(
      CHECK.replace('expect: { "ok": true }', 'expect: { "ok": true }, covers: ["CB-001"]'),
    ),
    bad: scenario(
      CHECK.replace('expect: { "ok": true }', 'expect: { "ok": true }, covers: ["CB-999"]'),
    ),
    message: /CB-999 is not an item of TESTING\.md/,
  },
  {
    rule: "no-manual-error-scan",
    good: scenario(CHECK),
    bad: scenario(`const errors = env.server.errors();\n${CHECK}`),
    message: /already checks the server log/,
  },
  {
    rule: "no-json-evidence",
    good: scenario(CHECK),
    bad: scenario(`const evidence = JSON.stringify(1);\n${CHECK}`),
    message: /rendered for you/,
  },
  {
    rule: "named-duration",
    good: scenario(`await t.pause(WAIT_MS, "r");\n${CHECK}`, "const WAIT_MS = 500;"),
    bad: scenario(`await t.pause(500, "r");\n${CHECK}`),
    message: /Name this duration as a constant/,
  },
  {
    rule: "named-duration",
    good: scenario(
      `await env.waitUntil(() => true, TIMEOUT_MS);\n${CHECK}`,
      "const TIMEOUT_MS = 500;",
    ),
    bad: scenario(`await env.waitUntil(() => true, 5000);\n${CHECK}`),
    message: /Name this duration as a constant/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.waitForServer("Alice", "hub");\n${CHECK}`),
    bad: scenario(`env.waitForServer("Alice", "hub");\n${CHECK}`),
    message: /`waitForServer` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.grant("a.b");\n${CHECK}`),
    bad: scenario(`env.grant("a.b");\n${CHECK}`),
    message: /`grant` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.revoke("a.b");\n${CHECK}`),
    bad: scenario(`env.revoke("a.b");\n${CHECK}`),
    message: /`revoke` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`const filled = [0].fill(1);\n[0].fill(2);\n${CHECK}`),
    bad: scenario(`env.fill([0, 0, 0], [1, 1, 1], "minecraft:stone");\n${CHECK}`),
    message: /`fill` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.give();\n${CHECK}`),
    bad: scenario(`env.give();\n${CHECK}`),
    message: /`give` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.hold();\n${CHECK}`),
    bad: scenario(`env.hold();\n${CHECK}`),
    message: /`hold` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.forceload();\n${CHECK}`),
    bad: scenario(`env.forceload();\n${CHECK}`),
    message: /`forceload` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.setWorldBorder();\n${CHECK}`),
    bad: scenario(`env.setWorldBorder();\n${CHECK}`),
    message: /`setWorldBorder` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.worldBorderSize();\n${CHECK}`),
    bad: scenario(`env.worldBorderSize();\n${CHECK}`),
    message: /`worldBorderSize` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.listen();\n${CHECK}`),
    bad: scenario(`env.listen();\n${CHECK}`),
    message: /`listen` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.matches();\n${CHECK}`),
    bad: scenario(`env.matches();\n${CHECK}`),
    message: /`matches` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.waitForPlayerAt();\n${CHECK}`),
    bad: scenario(`env.waitForPlayerAt();\n${CHECK}`),
    message: /`waitForPlayerAt` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.waitForBlock();\n${CHECK}`),
    bad: scenario(`env.waitForBlock();\n${CHECK}`),
    message: /`waitForBlock` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.lookAt();\n${CHECK}`),
    bad: scenario(`env.lookAt();\n${CHECK}`),
    message: /`lookAt` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.lookUp();\n${CHECK}`),
    bad: scenario(`env.lookUp();\n${CHECK}`),
    message: /`lookUp` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(`await env.bot("Alice").lookAt(0, 0, 0);\nawait alice.lookUp();\n${CHECK}`),
    bad: scenario(`env.bot("Alice").lookAt(0, 0, 0);\n${CHECK}`),
    message: /`lookAt` returns a promise/,
  },
  {
    rule: "await-harness",
    good: scenario(
      `const inventory = new Map();\ninventory.hold(1);\nrule.matches("x");\nserver.listen(80);\n${CHECK}`,
    ),
    bad: scenario(`alice.hold("stone");\n${CHECK}`),
    message: /`hold` returns a promise/,
  },
  {
    rule: "no-try-catch",
    good: scenario(CHECK),
    bad: scenario(`try {\n await env.settle();\n} catch {}\n${CHECK}`),
    message: /Do not catch errors/,
  },
  {
    rule: "absent-control",
    good: scenario(`${CHECK}\n${absent("reply")}`),
    bad: scenario(`${CHECK}\n${absent("missing")}`),
    message: /The control "missing" is not a check of this file/,
  },
  {
    rule: "absent-control",
    good: scenario(`${CHECK}\n${absent("reply")}`),
    bad: scenario(
      `${CHECK}\n${absent("reply").replace('window: { ms: WINDOW_MS, reason: "r" }', "window: WINDOW")}`,
    ),
    message: /`window` must be \{ ms, reason \}/,
  },
];

function absent(control: string): string {
  return `await t.checkAbsent({ key: "silence", title: "x", control: "${control}", window: { ms: WINDOW_MS, reason: "r" }, observe: () => ({ a: 1 }), expect: (o) => ({ "none": o.a === 1 }) });`;
}

describe("the paper-e2e lint rules (the compiled plugin)", () => {
  for (const [index, c] of cases.entries()) {
    it(`${c.rule} #${index}: accepts the good source and rejects the bad one`, () => {
      const file = c.file ?? "op-001.scenario.ts";
      const good = lint(c.rule, "op-001.scenario.ts", c.good);
      assert.equal(good.status, 0, good.output);
      const bad = lint(c.rule, file, c.bad);
      assert.notEqual(bad.status, 0, "the bad source passed");
      assert.match(bad.output, c.message);
    });
  }

  it("has a case for every rule of the plugin", async () => {
    const plugin = (await import(PLUGIN)) as { default: { rules: Record<string, unknown> } };
    const covered = new Set(cases.map((c) => c.rule));
    assert.deepEqual([...covered].toSorted(), Object.keys(plugin.default.rules).toSorted());
  });
});
