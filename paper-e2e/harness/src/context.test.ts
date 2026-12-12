import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ScenarioContext, renderEvidence } from "./context.ts";
import { Recorder } from "./recorder.ts";

function context(): { recorder: Recorder; t: ScenarioContext } {
  const recorder = new Recorder();
  return { recorder, t: new ScenarioContext(recorder, "OP-001") };
}

describe("ScenarioContext.check", () => {
  it("prefixes the scenario id and passes when every expectation holds", () => {
    const { recorder, t } = context();
    const passed = t.check({
      key: "reply",
      title: "The player is told",
      observed: { messages: ["Hello"] },
      expect: { "one message": true },
      covers: ["CB-001"],
    });
    assert.equal(passed, true);
    assert.deepEqual(recorder.results[0], {
      id: "OP-001:reply",
      title: "The player is told",
      status: "PASS",
      evidence: 'messages=["Hello"]',
      covers: ["CB-001"],
      expected: "one message",
    });
  });

  it("lists the expectations that failed", () => {
    const { recorder, t } = context();
    t.check({
      key: "reply",
      title: "t",
      observed: { n: 2 },
      expect: { "one message": false, "a sound": true },
    });
    assert.equal(recorder.results[0]?.status, "FAIL");
    assert.match(recorder.results[0]?.evidence ?? "", /^Not met: one message\. n=2$/);
  });

  it("uses the step as the executed column", async () => {
    const { recorder, t } = context();
    await t.step("Alice runs /hug", async () => {
      t.check({ key: "a", title: "t", observed: { x: 1 }, expect: { y: true } });
    });
    t.check({ key: "b", title: "t", observed: { x: 1 }, expect: { y: true } });
    assert.equal(recorder.results[0]?.executed, "Alice runs /hug");
    assert.equal(recorder.results[1]?.executed, undefined);
  });

  it("rejects an empty expectation, a bad key and a repeated key", () => {
    const { t } = context();
    assert.throws(
      () => t.check({ key: "a", title: "t", observed: { x: 1 }, expect: {} }),
      /expects nothing/,
    );
    assert.throws(
      () => t.check({ key: "OP-001:a", title: "t", observed: { x: 1 }, expect: { y: true } }),
      /kebab-case/,
    );
    t.check({ key: "a", title: "t", observed: { x: 1 }, expect: { y: true } });
    assert.throws(
      () => t.check({ key: "a", title: "t", observed: { x: 1 }, expect: { y: true } }),
      /used twice/,
    );
  });

  it("requires evidence and a reason for a pause", async () => {
    const { t } = context();
    assert.throws(
      () => t.check({ key: "a", title: "t", observed: {}, expect: { y: true } }),
      /observed/,
    );
    await assert.rejects(t.pause(1, " "), /reason/);
  });
});

describe("renderEvidence", () => {
  it("renders values as JSON in the given order", () => {
    assert.equal(renderEvidence({ b: [1], a: "x" }), 'b=[1] a="x"');
  });
});
