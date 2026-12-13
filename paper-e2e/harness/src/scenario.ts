import type { BotSpec } from "./bot.ts";
import type { E2eEnv } from "./env.ts";
import type { ProxyEnv } from "./proxy.ts";
import type { ScenarioContext } from "./context.ts";

/**
 * An executable scenario. `id` should match an operation in the plugin's TESTING.md
 * (for example `OP-001`) so results trace back to the test viewpoints.
 */
export interface Scenario {
  readonly id: string;
  readonly title: string;
  /**
   * Marks the scenario as skipped, with the reason: the owner has not decided yet whether the
   * plugin's behavior is a bug. Write the behavior you consider correct, and skip it; the run does
   * not start a server for it and does not fail because of it, the plan item stays covered, and the
   * report lists it under "Skipped (undecided)". `run --only <id>` and `run --include-skipped`
   * still run it, never counted. Remove the skip once the owner decided.
   */
  readonly skip?: string;
  /** Bots that must be connected before `run`: names, or objects with `recordPackets` / `locale`. */
  readonly bots?: readonly BotSpec[];
  /**
   * Files written into the server directory after the reset and before the server starts, as
   * `{ "plugins/MyPlugin/config.yml": "key: value\n" }`. Use it for per-scenario configuration.
   */
  readonly files?: Readonly<Record<string, string>>;
  /** Console commands to run after the server starts. */
  readonly setupCommands?: readonly string[];
  /** Log errors the scenario provokes on purpose; the implicit error check leaves them out. */
  readonly expectedErrors?: readonly ExpectedError[];
  /** Arrange: runs after the bots have joined. A throw here aborts the scenario. */
  setup?(env: E2eEnv): Promise<void>;
  run(env: E2eEnv, t: ScenarioContext): Promise<void>;
}

/** An error line that a scenario causes on purpose, and the reason why. */
export interface ExpectedError {
  readonly pattern: RegExp;
  /** Why the error is part of the behavior under test (a plan item, a documented failure mode). */
  readonly because: string;
}

/**
 * Declares a scenario. Every scenario also gets an implicit `<id>:server-errors` check (see
 * `execute`): no unexpected errors in the server log from its start to the end of the scenario.
 */
export function scenario(definition: Scenario): Scenario {
  return definition;
}

/**
 * A scenario for a Velocity proxy (the project's `platform` is `velocity`): a proxy with the
 * plugin under test, plain Paper backends for the players to stay on, and bots connected to the
 * proxy. A plugin that needs a Paper half is outside this environment.
 */
export interface ProxyScenario {
  readonly platform: "velocity";
  readonly id: string;
  readonly title: string;
  /** See {@link Scenario.skip}. */
  readonly skip?: string;
  readonly bots?: readonly BotSpec[];
  /** Names of the backend servers (registered in this order; the first is where players join). Default: `["lobby"]`. */
  readonly backends?: readonly string[];
  /** Files written under the proxy directory before it starts, such as `plugins/MyPlugin/config.yml`. */
  readonly files?: Readonly<Record<string, string>>;
  /** Proxy console commands run after the proxy starts and before the bots join (for example `lp group default permission set ...`). */
  readonly setupCommands?: readonly string[];
  /** Log errors (of the proxy and the backends) the scenario provokes on purpose. */
  readonly expectedErrors?: readonly ExpectedError[];
  /** Arrange: runs after the bots have joined. A throw here aborts the scenario. */
  setup?(env: ProxyEnv): Promise<void>;
  run(env: ProxyEnv, t: ScenarioContext): Promise<void>;
}

/** Declares a scenario for a Velocity proxy; see {@link scenario}. */
export function proxyScenario(definition: Omit<ProxyScenario, "platform">): ProxyScenario {
  return { platform: "velocity", ...definition };
}

export type AnyScenario = Scenario | ProxyScenario;
