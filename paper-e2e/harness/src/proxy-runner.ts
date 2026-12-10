import { cpSync, existsSync, mkdirSync, rmSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { Recorder, type CheckResult } from "./recorder.ts";
import type { ProxyScenario } from "./scenario.ts";
import { ProxyEnv } from "./proxy.ts";
import { DEFAULT_JVM_ARGS } from "./paper.ts";
import { cdsReadArgs, createSlot, removeSlot, slotDir, warmUp } from "./slots.ts";

export interface ProxyRunOptions {
  /** The prepared proxy directory (`velocity.jar` and `plugins/`). */
  readonly proxyDir: string;
  /** The prepared Paper directory the backends are copied from. */
  readonly backendDir: string;
  readonly java: string;
  readonly clientVersion: string;
  readonly resetPaths?: readonly string[];
  readonly recordPackets?: RegExp;
  readonly parallel?: number;
  /** Port of the first proxy; a worker uses `basePort + 10 * worker` for the proxy and the next ports for its backends. */
  readonly basePort?: number;
  readonly cds?: boolean;
  readonly logDir?: string;
}

/**
 * Runs proxy scenarios, each on a fresh proxy and fresh backends. With `parallel > 1` the
 * scenarios run in isolated copies on different ports; the results keep the order of `scenarios`.
 */
export async function runProxyScenarios(
  scenarios: readonly ProxyScenario[],
  options: ProxyRunOptions,
): Promise<Recorder> {
  const parallel = Math.max(1, Math.min(options.parallel ?? 1, scenarios.length));
  const basePort = options.basePort ?? 25565;
  let cdsArgs: string[] = [];
  if (options.cds ?? true) {
    await warmUp(options.backendDir, options.java);
    cdsArgs = cdsReadArgs(options.backendDir);
  }
  const jvmArgs = [...DEFAULT_JVM_ARGS, ...cdsArgs];
  const results: (readonly CheckResult[])[] = scenarios.map(() => []);
  let next = 0;
  const worker = async (index: number): Promise<void> => {
    const proxyDir = `${slotDir(options.proxyDir, index)}`;
    rmSync(proxyDir, { recursive: true, force: true });
    cpSync(options.proxyDir, proxyDir, { recursive: true });
    try {
      for (let current = next++; current < scenarios.length; current = next++) {
        const scenario = scenarios[current];
        if (scenario !== undefined) {
          results[current] = await runOne(scenario, options, {
            proxyDir,
            port: basePort + index * 10,
            slotBase: index * 10,
            jvmArgs,
          });
        }
      }
    } finally {
      rmSync(proxyDir, { recursive: true, force: true });
    }
  };
  await Promise.all(Array.from({ length: parallel }, (_, index) => worker(index)));
  const recorder = new Recorder();
  for (const group of results) {
    recorder.append(group);
  }
  return recorder;
}

async function runOne(
  scenario: ProxyScenario,
  options: ProxyRunOptions,
  worker: { proxyDir: string; port: number; slotBase: number; jvmArgs: readonly string[] },
): Promise<readonly CheckResult[]> {
  const recorder = new Recorder();
  const names = scenario.backends ?? ["lobby"];
  const backends = names.map((name, k) => ({
    name,
    port: worker.port + 1 + k,
    slot: worker.slotBase + k,
    dir: createSlot(options.backendDir, worker.slotBase + k),
  }));
  const env = new ProxyEnv({
    proxy: { dir: worker.proxyDir, java: options.java },
    backends: backends.map((backend) => ({
      name: backend.name,
      port: backend.port,
      server: {
        dir: backend.dir,
        java: options.java,
        jar: join(options.backendDir, "paper.jar"),
        jvmArgs: worker.jvmArgs,
      },
    })),
    port: worker.port,
    clientVersion: options.clientVersion,
    ...(options.resetPaths === undefined ? {} : { resetPaths: options.resetPaths }),
    ...(options.recordPackets === undefined ? {} : { recordPackets: options.recordPackets }),
  });
  try {
    await env.start({
      fresh: true,
      files: scenario.files ?? {},
      setupCommands: scenario.setupCommands ?? [],
    });
    await env.join(...(scenario.bots ?? []));
    await scenario.run(env, recorder);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    recorder.check(
      `${scenario.id}:crash`,
      `${scenario.title}: scenario aborted`,
      false,
      message,
      scenario.covers ?? [],
    );
  } finally {
    await env.stop().catch((error: unknown) => {
      console.error(`failed to stop the proxy cleanly: ${String(error)}`);
    });
    archive(worker.proxyDir, options.logDir, scenario.id, "proxy");
    for (const backend of backends) {
      archive(backend.dir, options.logDir, scenario.id, backend.name);
      removeSlot(options.backendDir, backend.slot);
    }
  }
  return recorder.results;
}

function archive(dir: string, logDir: string | undefined, id: string, name: string): void {
  const source = join(dir, "e2e-console.log");
  if (logDir === undefined || !existsSync(source)) {
    return;
  }
  mkdirSync(logDir, { recursive: true });
  copyFileSync(source, join(logDir, `${id.replaceAll(/[^\w.-]/g, "_")}.${name}.log`));
}
