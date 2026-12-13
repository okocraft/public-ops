import { ScenarioContext } from "./context.ts";
import type { BotEnv } from "./env.ts";
import type { Plan } from "./plan.ts";
import type { Recorder } from "./recorder.ts";
import type { ExpectedError } from "./scenario.ts";

interface Runnable<E> {
  readonly id: string;
  readonly title: string;
  readonly expectedErrors?: readonly ExpectedError[];
  setup?(env: E): Promise<void>;
  run(env: E, t: ScenarioContext): Promise<void>;
}

/**
 * Runs the body of a scenario on a started environment whose bots have joined: `setup`, `run`, and
 * the implicit check that no server logged an error from the start of its log on (so an error of
 * the plugin's `onEnable` counts, which happens before any bot joins). A throw is recorded as a FAIL
 * (the scenario aborted), never skipped.
 */
export async function execute<E extends BotEnv>(
  env: E,
  scenario: Runnable<E>,
  recorder: Recorder,
  plan: Plan | null = null,
): Promise<void> {
  const t = new ScenarioContext(recorder, scenario.id, plan?.get(scenario.id)?.covers ?? []);
  try {
    await scenario.setup?.(env);
    await scenario.run(env, t);
    t.finish();
  } catch (error) {
    recordCrash(recorder, scenario, error);
    return;
  }
  const expected = scenario.expectedErrors ?? [];
  const errors = env.logs
    .flatMap((log) => log.errors())
    .filter((line) => !expected.some((e) => e.pattern.test(line)));
  t.check({
    key: "server-errors",
    title: "The server log has no errors from the start of the server to the end of the scenario",
    observed: { errors },
    expect: { "no ERROR or FATAL line": errors.length === 0 },
  });
}

/** Records a scenario that threw before it could finish. */
export function recordCrash(
  recorder: Recorder,
  scenario: { readonly id: string; readonly title: string },
  error: unknown,
): void {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  recorder.check(`${scenario.id}:crash`, `${scenario.title}: scenario aborted`, false, message);
}
