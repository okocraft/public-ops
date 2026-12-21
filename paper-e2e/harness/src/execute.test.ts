import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ScenarioContext } from "./context.ts";
import type { BotEnv } from "./env.ts";
import { execute } from "./execute.ts";
import { PaperServer } from "./paper.ts";
import { Recorder } from "./recorder.ts";

/** An environment whose only content is a log: `execute` needs nothing else of it. */
function envWithLog(lines: string[]): { env: BotEnv; server: PaperServer } {
  const server = new PaperServer({ dir: "/nonexistent" });
  server.lines.push(...lines);
  return { env: { logs: [server] } as unknown as BotEnv, server };
}

const scenario = { id: "OP-001", title: "t", run: () => Promise.resolve() };
const status = (recorder: Recorder): string | undefined =>
  recorder.results.find((r) => r.id === "OP-001:server-errors")?.status;

describe("the implicit server-errors check", () => {
  it("fails for an error logged while the plugin enabled, before any bot joined", async () => {
    const { env } = envWithLog([
      "[12:00:00 INFO]: [Plugin] Enabling Plugin v1",
      "[12:00:00 ERROR]: [Plugin] Failed to load the config",
    ]);
    const recorder = new Recorder();
    await execute(env, scenario, recorder);
    assert.equal(status(recorder), "FAIL");
    assert.match(recorder.results[0]?.evidence ?? "", /Failed to load the config/);
  });

  it("still ignores the known noise and the errors the scenario expects", async () => {
    const { env } = envWithLog([
      "[12:00:00 ERROR]: No key layers in MapLike[{}]",
      "[12:00:01 ERROR]: Planned failure",
    ]);
    const recorder = new Recorder();
    await execute(
      env,
      { ...scenario, expectedErrors: [{ pattern: /Planned failure/, because: "plan item" }] },
      recorder,
    );
    assert.equal(status(recorder), "PASS");
  });

  it("passes for a clean log", async () => {
    const { env } = envWithLog(["[12:00:00 INFO]: Done (3s)!"]);
    const recorder = new Recorder();
    await execute(env, scenario, recorder);
    assert.equal(status(recorder), "PASS");
  });
});

const run = async (
  body: Parameters<typeof execute>[1]["run"],
  stopOnFailure: boolean,
): Promise<Recorder> => {
  const { env } = envWithLog(["[12:00:00 INFO]: Done (3s)!"]);
  const recorder = new Recorder();
  await execute(env, { ...scenario, run: body }, recorder, null, stopOnFailure);
  return recorder;
};
const fail = (t: ScenarioContext, key: string): void => {
  t.check({ key, title: "t", observed: { x: 1 }, expect: { never: false } });
};

describe("execute with stopOnFailure", () => {
  it("ends the scenario at its first failing check without a crash or the log check", async () => {
    let reached = false;
    const recorder = await run((_env, t) => {
      fail(t, "first");
      reached = true;
      return Promise.resolve();
    }, true);
    assert.equal(reached, false);
    assert.deepEqual(
      recorder.results.map((r) => [r.id, r.status]),
      [["OP-001:first", "FAIL"]],
    );
  });

  it("runs on past a failing check when it is off", async () => {
    const recorder = await run((_env, t) => {
      fail(t, "first");
      fail(t, "second");
      return Promise.resolve();
    }, false);
    assert.deepEqual(
      recorder.results.map((r) => r.id),
      ["OP-001:first", "OP-001:second", "OP-001:server-errors"],
    );
  });

  it("still records a real crash", async () => {
    const recorder = await run(() => Promise.reject(new Error("boom")), true);
    assert.equal(recorder.results[0]?.id, "OP-001:crash");
  });
});
