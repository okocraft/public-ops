import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CheckResult } from "./recorder.ts";
import { exitCode, vacuousScenarios } from "./project.ts";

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
