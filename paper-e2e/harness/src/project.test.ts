import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CheckResult } from "./recorder.ts";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanReport,
  crashedScenarios,
  exitCode,
  runWithSkips,
  vacuousScenarios,
} from "./project.ts";
import { Recorder } from "./recorder.ts";
import { scenario } from "./scenario.ts";

const result = (id: string, status: CheckResult["status"]): CheckResult => ({
  id,
  title: "t",
  status,
  evidence: "e",
  covers: [],
});

describe("exitCode", () => {
  it("fails a normal run on a FAIL or an UNVERIFIED", () => {
    assert.equal(exitCode([result("A:x", "PASS"), result("A:y", "FAIL")], false), 1);
    assert.equal(exitCode([result("A:x", "PASS"), result("A:y", "UNVERIFIED")], false), 1);
    assert.equal(exitCode([result("A:x", "PASS")], false), 0);
  });

  it("passes a control run only when every scenario failed somewhere", () => {
    const failing = [result("A:x", "FAIL"), result("A:y", "PASS"), result("B:x", "FAIL")];
    assert.equal(exitCode(failing, true), 0);
    const vacuous = [...failing, result("C:x", "PASS")];
    assert.deepEqual(vacuousScenarios(vacuous), ["C"]);
    assert.equal(exitCode(vacuous, true), 1);
  });

  it("does not count a crash as a check that failed", () => {
    assert.deepEqual(vacuousScenarios([result("A:crash", "FAIL"), result("A:x", "PASS")]), ["A"]);
  });
});

describe("a crash in a control run", () => {
  it("fails the run, whether or not other checks of the scenario passed, and is named as a crash", () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (message: string) => errors.push(message);
    try {
      const results = [
        result("A:crash", "FAIL"),
        result("B:x", "PASS"),
        result("B:crash", "FAIL"),
        result("C:x", "FAIL"),
        result("D:x", "PASS"),
      ];
      assert.deepEqual(crashedScenarios(results), ["A", "B"]);
      assert.equal(exitCode(results, true), 1);
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 2);
    assert.match(errors[0] ?? "", /nothing failed without the plugin in D\b/);
    assert.match(errors[1] ?? "", /A, B crashed/);
  });

  it("is still a failure of a normal run", () => {
    assert.equal(exitCode([result("A:crash", "FAIL")], false), 1);
  });
});

describe("cleanReport", () => {
  it("removes the logs and the report of an earlier run and nothing else", () => {
    const out = mkdtempSync(join(tmpdir(), "e2e-report-"));
    mkdirSync(join(out, "logs"));
    writeFileSync(join(out, "logs", "OP-OLD.log"), "stale");
    writeFileSync(join(out, "logs", "keep.txt"), "mine");
    writeFileSync(join(out, "report.md"), "previous report");
    writeFileSync(join(out, "results.json"), "[]");
    writeFileSync(join(out, "notes.txt"), "mine");
    cleanReport(out);
    assert.ok(!existsSync(join(out, "logs", "OP-OLD.log")));
    assert.ok(!existsSync(join(out, "report.md")));
    assert.ok(!existsSync(join(out, "results.json")));
    for (const kept of ["logs/keep.txt", "notes.txt"]) {
      assert.ok(existsSync(join(out, kept)), kept);
    }
    cleanReport(join(out, "missing")); // nothing to clean is fine
  });
});

const skipped = (id: string, status: CheckResult["status"]): CheckResult => ({
  ...result(id, status),
  skipReason: "undecided",
});

const define = (id: string, skip?: string) =>
  scenario({ id, title: `title ${id}`, ...(skip === undefined ? {} : { skip }), async run() {} });

describe("skipped scenarios", () => {
  it("never fail a normal run, whatever they report", () => {
    const results = [
      result("A:x", "PASS"),
      skipped("S:skipped", "SKIPPED"),
      skipped("T:x", "FAIL"),
      skipped("T:y", "UNVERIFIED"),
    ];
    assert.equal(exitCode(results, false), 0);
    assert.equal(exitCode([skipped("S:skipped", "SKIPPED")], false), 0);
    assert.equal(exitCode([result("A:x", "FAIL"), skipped("S:skipped", "SKIPPED")], false), 1);
  });

  it("are not part of the control run's every-scenario-must-fail gate", () => {
    const results = [
      result("A:x", "FAIL"),
      skipped("S:skipped", "SKIPPED"),
      skipped("T:x", "PASS"),
    ];
    assert.deepEqual(vacuousScenarios(results), []);
    assert.equal(exitCode(results, true), 0);
  });
});

describe("runWithSkips", () => {
  const all = [define("A-1"), define("S-1", "undecided"), define("A-2")];
  const options = { java: "java", only: [] as string[], parallel: 1, cds: false, refresh: false };

  /** A start that records which scenarios it got and fails each of them. */
  async function started(extra: Partial<typeof options> & { includeSkipped?: boolean }) {
    const got: string[] = [];
    const recorder = await runWithSkips(all, { ...options, ...extra }, async (run) => {
      got.push(...run.map((s) => s.id));
      const failing = new Recorder();
      for (const s of run) {
        failing.check(`${s.id}:x`, s.title, false, "seen");
      }
      return failing;
    });
    return { got, results: recorder.results };
  }

  it("does not start a skipped scenario, and reports it as SKIPPED in order", async () => {
    const { got, results } = await started({});
    assert.deepEqual(got, ["A-1", "A-2"]);
    assert.deepEqual(
      results.map((r) => [r.id, r.status, r.skipReason]),
      [
        ["A-1:x", "FAIL", undefined],
        ["S-1:skipped", "SKIPPED", "undecided"],
        ["A-2:x", "FAIL", undefined],
      ],
    );
    assert.equal(results[1]?.evidence, "undecided");
  });

  it("starts nothing when everything selected is skipped", async () => {
    const recorder = await runWithSkips([define("S-1", "undecided")], options, async () => {
      throw new Error("must not start");
    });
    assert.deepEqual(
      recorder.results.map((r) => r.status),
      ["SKIPPED"],
    );
  });

  for (const extra of [{ includeSkipped: true }, { only: ["S-1"] }]) {
    it(`runs it with ${Object.keys(extra)[0]}, and its results never count`, async () => {
      const { got, results } = await started(extra);
      assert.ok(got.includes("S-1"));
      const own = results.find((r) => r.id === "S-1:x");
      assert.equal(own?.status, "FAIL");
      assert.equal(own?.skipReason, "undecided");
      assert.equal(own?.skipTitle, "title S-1");
      assert.equal(
        exitCode(
          results.filter((r) => r.id.startsWith("S-")),
          false,
        ),
        0,
      );
    });
  }

  it("rejects an empty reason", async () => {
    const { assertSkipReasons } = await import("./skip.ts");
    assert.throws(
      () => assertSkipReasons([define("S-2", " ")]),
      /S-2: skip must be a non-empty string/,
    );
    assert.doesNotThrow(() => assertSkipReasons(all));
  });
});
