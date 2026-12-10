import type { BotSpec } from "./bot.ts";
import type { E2eEnv } from "./env.ts";
import type { ProxyEnv } from "./proxy.ts";
import { Recorder } from "./recorder.ts";

/**
 * An executable scenario. `id` should match an operation in the plugin's TESTING.md
 * (for example `OP-001`) so results trace back to the test viewpoints.
 */
export interface Scenario {
  readonly id: string;
  readonly title: string;
  /** Viewpoint / behavior IDs exercised by this scenario, copied from TESTING.md. */
  readonly covers?: readonly string[];
  /** Bots that must be connected before `run`: names, or objects with `recordPackets` / `locale`. */
  readonly bots?: readonly BotSpec[];
  /**
   * Files written into the server directory after the reset and before the server starts, as
   * `{ "plugins/MyPlugin/config.yml": "key: value\n" }`. Use it for per-scenario configuration.
   */
  readonly files?: Readonly<Record<string, string>>;
  /** Console commands to run after the server starts. */
  readonly setupCommands?: readonly string[];
  run(env: E2eEnv, recorder: Recorder): Promise<void>;
}

export function defineScenario(scenario: Scenario): Scenario {
  return scenario;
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
  readonly covers?: readonly string[];
  readonly bots?: readonly BotSpec[];
  /** Names of the backend servers (registered in this order; the first is where players join). Default: `["lobby"]`. */
  readonly backends?: readonly string[];
  /** Files written under the proxy directory before it starts, such as `plugins/MyPlugin/config.yml`. */
  readonly files?: Readonly<Record<string, string>>;
  /** Proxy console commands run after the proxy starts and before the bots join (for example `lp group default permission set ...`). */
  readonly setupCommands?: readonly string[];
  run(env: ProxyEnv, recorder: Recorder): Promise<void>;
}

export function defineProxyScenario(scenario: Omit<ProxyScenario, "platform">): ProxyScenario {
  return { platform: "velocity", ...scenario };
}

export type AnyScenario = Scenario | ProxyScenario;
