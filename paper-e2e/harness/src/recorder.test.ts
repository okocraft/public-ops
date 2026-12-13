import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Recorder, type CheckResult } from "./recorder.ts";

describe("Recorder", () => {
  it("counts results by status", () => {
    const recorder = new Recorder();
    recorder.check("A", "a", true, "seen");
    recorder.check("B", "b", false, "not seen");
    recorder.unverified("C", "c", "no client support");
    assert.deepEqual(recorder.summary(), { PASS: 1, FAIL: 1, UNVERIFIED: 1, SKIPPED: 0 });
  });

  it("rejects a check without evidence", () => {
    assert.throws(() => new Recorder().check("A", "a", true, "  "));
  });

  it("escapes table separators in the report", () => {
    const recorder = new Recorder();
    recorder.check("A", "a|b", true, "x\ny");
    assert.match(recorder.toMarkdown(), /a\\\|b/);
  });
});

describe("Recorder report columns", () => {
  it("renders executed and expected, or a dash", () => {
    const recorder = new Recorder();
    recorder.check("A", "a", true, "seen", [], { executed: "kill A", expected: "1 message" });
    recorder.check("B", "b", true, "seen");
    const [, , first, second] = recorder.toMarkdown().split("\n");
    assert.match(first ?? "", /\| kill A \| 1 message \| seen \|/);
    assert.match(second ?? "", /\| - \| - \| seen \|/);
  });
});

describe("Recorder with skipped scenarios", () => {
  const skipped: CheckResult = {
    id: "S-001:skipped",
    title: "Undecided",
    status: "SKIPPED",
    evidence: "Is the double hug a bug?",
    covers: [],
    skipReason: "Is the double hug a bug?",
    skipTitle: "Undecided",
  };

  it("counts a skipped scenario once and its results nowhere else", () => {
    const recorder = new Recorder();
    recorder.append([
      skipped,
      { ...skipped, id: "S-002:x", status: "FAIL", skipReason: "r" },
      { ...skipped, id: "S-002:server-errors", status: "PASS", skipReason: "r" },
    ]);
    recorder.check("A:x", "a", true, "seen");
    assert.deepEqual(recorder.summary(), { PASS: 1, FAIL: 0, UNVERIFIED: 0, SKIPPED: 2 });
  });

  it("lists them first, in their own section, and marks the ones that ran", () => {
    const recorder = new Recorder();
    recorder.append([
      skipped,
      {
        ...skipped,
        id: "S-002:x",
        title: "a check",
        skipTitle: "Second",
        status: "FAIL",
        skipReason: "r",
      },
    ]);
    const markdown = recorder.toMarkdown();
    assert.match(markdown, /^## Skipped \(undecided\)/);
    assert.match(markdown, /\| S-001 \| Undecided \| Is the double hug a bug\? \| not run \|/);
    assert.match(
      markdown,
      /\| S-002 \|.*\| run for investigation \(skipped scenario, not counted\) \|/,
    );
    assert.match(markdown, /\| S-002:x \| FAIL \(skipped scenario, not counted\) \|/);
    assert.doesNotMatch(markdown, /S-001:skipped/);
    assert.match(markdown, /PASS 0 \/ FAIL 0 \/ UNVERIFIED 0 \/ SKIPPED 2$/);
  });

  it("has no skipped section without skipped scenarios", () => {
    const recorder = new Recorder();
    recorder.check("A:x", "a", true, "seen");
    assert.doesNotMatch(recorder.toMarkdown(), /Skipped/);
  });
});
