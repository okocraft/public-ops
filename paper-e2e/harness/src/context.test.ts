import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ScenarioContext, ScenarioSettled, renderEvidence } from "./context.ts";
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

  it("does not nest steps", async () => {
    const { t } = context();
    await assert.rejects(
      t.step("outer", async () => {
        await t.step("inner", async () => {});
      }),
      /steps do not nest/,
    );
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

const absent = (control: string) => ({
  key: "quiet",
  title: "Nothing arrives",
  control,
  window: { ms: 1, reason: "a hug would arrive within this" },
  observe: () => ({ received: 0 }),
  expect: (o: { received: number }) => ({ "nothing was received": o.received === 0 }),
});

describe("ScenarioContext.checkAbsent", () => {
  it("records the result once the control passed", async () => {
    const { recorder, t } = context();
    await t.checkAbsent(absent("positive"));
    t.check({ key: "positive", title: "t", observed: { x: 1 }, expect: { y: true } });
    t.finish();
    const quiet = recorder.results.find((r) => r.id === "OP-001:quiet");
    assert.equal(quiet?.status, "PASS");
    assert.match(quiet?.evidence ?? "", /control=OP-001:positive/);
  });

  it("is UNVERIFIED when the control did not pass", async () => {
    const { recorder, t } = context();
    await t.checkAbsent(absent("positive"));
    t.check({ key: "positive", title: "t", observed: { x: 1 }, expect: { y: false } });
    t.finish();
    assert.equal(recorder.results.find((r) => r.id === "OP-001:quiet")?.status, "UNVERIFIED");
  });

  it("fails when the observation contradicts the expectation", async () => {
    const { recorder, t } = context();
    await t.checkAbsent({ ...absent("positive"), observe: () => ({ received: 2 }) });
    t.check({ key: "positive", title: "t", observed: { x: 1 }, expect: { y: true } });
    t.finish();
    assert.equal(recorder.results.find((r) => r.id === "OP-001:quiet")?.status, "FAIL");
  });

  it("rejects a control that was never recorded", async () => {
    const { t } = context();
    await t.checkAbsent(absent("missing"));
    assert.throws(() => t.finish(), /never recorded/);
  });
});

const settling = (): { recorder: Recorder; t: ScenarioContext } => {
  const recorder = new Recorder();
  return { recorder, t: new ScenarioContext(recorder, "OP-001", [], true) };
};

describe("ScenarioContext that stops on failure", () => {
  const failing = { key: "bad", title: "t", observed: { x: 1 }, expect: { y: false } };

  it("keeps going while the checks pass", () => {
    const { recorder, t } = settling();
    t.check({ ...failing, key: "good", expect: { y: true } });
    t.check({ ...failing, key: "good-too", expect: { y: true } });
    assert.equal(recorder.results.length, 2);
  });

  it("records the first failing check, then throws", () => {
    const { recorder, t } = settling();
    assert.throws(() => t.check(failing), ScenarioSettled);
    assert.equal(recorder.results[0]?.status, "FAIL");
  });

  it("judges a must-not-happen check at once when its control already passed", async () => {
    const { recorder, t } = settling();
    t.check({ ...failing, key: "positive", expect: { y: true } });
    await assert.rejects(
      t.checkAbsent({ ...absent("positive"), observe: () => ({ received: 2 }) }),
      ScenarioSettled,
    );
    assert.equal(recorder.results.find((r) => r.id === "OP-001:quiet")?.status, "FAIL");
  });

  it("waits for a control that is not recorded yet", async () => {
    const { recorder, t } = settling();
    await t.checkAbsent({ ...absent("positive"), observe: () => ({ received: 2 }) });
    assert.equal(recorder.results.length, 0);
    t.check({ ...failing, key: "positive", expect: { y: true } });
    assert.throws(() => t.finish(), ScenarioSettled);
    assert.equal(recorder.results.find((r) => r.id === "OP-001:quiet")?.status, "FAIL");
  });

  it("does not throw for an UNVERIFIED check", async () => {
    const { recorder, t } = settling();
    t.unverified({ key: "positive", title: "t", reason: "r" });
    await t.checkAbsent(absent("positive"));
    assert.equal(recorder.results.find((r) => r.id === "OP-001:quiet")?.status, "UNVERIFIED");
  });
});
