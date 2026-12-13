import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CheckResult } from "./recorder.ts";
import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanReport, crashedScenarios, exitCode, vacuousScenarios } from "./project.ts";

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
