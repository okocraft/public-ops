import { PaperServer, type PaperServerOptions } from "./paper.ts";
import { BotEnv } from "./env.ts";
import { parseHelperLine, type HelperLine } from "./helper-log.ts";
import { LUCKPERMS_REPLY, permissionCommand, type PermissionValue } from "./permissions.ts";
import { sleep } from "./text.ts";

/** A player on the proxy, as `e2eplayers` reports it. */
export interface ProxyPlayer {
  readonly name: string;
  /** The backend server the player is on, or `null` while connecting or when there is none. */
  readonly server: string | null;
}

export interface ProxyEnvOptions {
  /** The proxy: `dir`, `java` and `jar` (the options of a Paper server; `kind` is set for you). */
  readonly proxy: PaperServerOptions;
  /** Backend Paper servers in the order they are registered; the first one is the one players join. */
  readonly backends: readonly {
    readonly name: string;
    readonly server: PaperServerOptions;
    readonly port: number;
  }[];
  /** Port of the proxy (the bots connect here). */
  readonly port: number;
  readonly clientVersion: string;
  readonly resetPaths?: readonly string[];
  readonly recordPackets?: RegExp;
}

/** `velocity.toml` of a test proxy: loopback, offline, no forwarding, the given backends. */
export function velocityConfig(
  port: number,
  backends: readonly { name: string; port: number }[],
): string {
  for (const { name } of backends) {
    // The names are bare TOML keys of [servers], and `try` is the list beside them.
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name === "try") {
      throw new Error(
        `Backend name "${name}" must consist of letters, digits, "_" and "-", and not be "try".`,
      );
    }
  }
  return [
    'config-version = "2.7"',
    `bind = "127.0.0.1:${port}"`,
    'motd = "e2e"',
    "show-max-players = 20",
    // The test proxy is unauthenticated and bound to loopback, like the test Paper servers.
    "online-mode = false",
    "force-key-authentication = false",
    "prevent-client-proxy-connections = false",
    'player-info-forwarding-mode = "none"',
    "[servers]",
    ...backends.map((backend) => `${backend.name} = "127.0.0.1:${backend.port}"`),
    `try = [${backends
      .slice(0, 1)
      .map((backend) => `"${backend.name}"`)
      .join(", ")}]`,
    "[forced-hosts]",
    "[advanced]",
    // All bots connect from 127.0.0.1: the default limit (one login per address every 3 seconds)
    // would silently drop every bot after the first.
    "login-ratelimit = 0",
    "[query]",
    "enabled = false",
    "",
  ].join("\n");
}

/**
 * A running Velocity proxy with plain Paper backends (the players need somewhere to be) and the
 * bots connected to the proxy. The plugin under test is on the proxy only; a plugin that needs
 * its Paper half, or a Paper plugin and a Velocity plugin together, is outside this environment.
 */
export class ProxyEnv extends BotEnv {
  readonly proxy: PaperServer;
  readonly backends: Record<string, PaperServer> = {};
  readonly #options: ProxyEnvOptions;

  constructor(options: ProxyEnvOptions) {
    super({
      clientVersion: options.clientVersion,
      recordPackets: options.recordPackets,
      port: options.port,
    });
    this.#options = options;
    this.proxy = new PaperServer({
      ...options.proxy,
      kind: "velocity",
      velocityConfig: velocityConfig(options.port, options.backends),
    });
    for (const backend of options.backends) {
      this.backends[backend.name] = new PaperServer({
        ...backend.server,
        properties: { ...backend.server.properties, "server-port": String(backend.port) },
      });
    }
  }

  protected get console(): PaperServer {
    return this.proxy;
  }

  get logs(): readonly PaperServer[] {
    return [this.proxy, ...Object.values(this.backends)];
  }

  /** The backend that `name` registers: use it for its console and log. */
  backend(name: string): PaperServer {
    const server = this.backends[name];
    if (server === undefined) {
      throw new Error(`No backend ${name}. Declared: ${Object.keys(this.backends).join(", ")}`);
    }
    return server;
  }

  /**
   * Starts the backends, then the proxy. With `fresh`, worlds and `resetPaths` are deleted first.
   * `files` are written under the proxy directory (for example `plugins/MyPlugin/config.yml`).
   */
  async start(
    options: {
      fresh?: boolean;
      files?: Readonly<Record<string, string>>;
      setupCommands?: readonly string[];
    } = {},
  ): Promise<void> {
    await Promise.all(
      Object.values(this.backends).map(async (backend) => {
        if (options.fresh ?? true) {
          backend.reset();
        }
        await backend.start();
      }),
    );
    if (options.fresh ?? true) {
      this.proxy.reset(this.#options.resetPaths);
    }
    this.proxy.writeFiles(options.files ?? {});
    await this.proxy.start();
    for (const command of options.setupCommands ?? []) {
      this.proxy.command(command);
      await sleep(300);
    }
  }

  /** The players on the proxy and the backend each one is on. */
  async players(): Promise<ProxyPlayer[]> {
    const lines = await this.proxy.runUntil("e2eplayers", /E2E PLAYERS /, 3000);
    return lines.flatMap((line): ProxyPlayer[] => {
      const parsed: HelperLine | null = parseHelperLine(line);
      if (parsed?.tag !== "PLAYER") {
        return [];
      }
      const server = parsed.fields["server"];
      return [
        {
          name: parsed.fields["name"] ?? "",
          server: server === undefined || server === "-" ? null : server,
        },
      ];
    });
  }

  /** Waits until a player is on a backend (or `timeoutMs` passes) and returns where they are. */
  async serverOf(name: string, timeoutMs = 10_000): Promise<string | null> {
    let found: string | null = null;
    await this.waitUntil(
      async () => {
        found = (await this.players()).find((player) => player.name === name)?.server ?? null;
        return found !== null;
      },
      timeoutMs,
      500,
    );
    return found;
  }

  /** Waits until the player is on the backend (default 15 s); returns whether they got there. */
  async waitForServer(name: string, backend: string, timeoutMs = 15_000): Promise<boolean> {
    return await this.waitUntil(
      async () => (await this.serverOf(name, 500)) === backend,
      timeoutMs,
      500,
    );
  }

  /**
   * Sets a permission of one player through LuckPerms (declare `"dependencies": ["luckperms"]` in the
   * config): `true`/`false` set the node, `unset` removes it. Resolves with the lines LuckPerms printed
   * once it has answered. Test permissions with this, not with `op`. The proxy may need a moment to
   * apply the change, so wait for the effect, not for a fixed time.
   */
  async permission(name: string, node: string, value: PermissionValue): Promise<string[]> {
    return await this.#luckPerms(permissionCommand("lpv", `user ${name}`, node, value));
  }

  /** Grants a permission node to every player (LuckPerms' default group); see {@link permission}. */
  async grant(node: string): Promise<string[]> {
    return await this.#luckPerms(permissionCommand("lpv", "group default", node, "true"));
  }

  /** Takes a node away from the default group again, after {@link grant}. */
  async revoke(node: string): Promise<string[]> {
    return await this.#luckPerms(permissionCommand("lpv", "group default", node, "unset"));
  }

  async #luckPerms(command: string): Promise<string[]> {
    return await this.proxy.runUntil(command, LUCKPERMS_REPLY, 3000, 150);
  }

  /**
   * Waits until the proxy has a command registered (and returns whether it does). Plugins may
   * register their commands some time after the proxy started, so wait for the command before the
   * first use instead of sleeping.
   */
  async waitForCommand(name: string, timeoutMs = 20_000): Promise<boolean> {
    return await this.waitUntil(
      async () => {
        const lines = await this.proxy.runUntil(`e2ecommand ${name}`, /E2E (COMMAND|ERROR)/, 3000);
        return lines.some((line) => parseHelperLine(line)?.fields["exists"] === "true");
      },
      timeoutMs,
      500,
    );
  }

  /** Runs a command as the player, the way the player's own input is processed (`e2eexec`). */
  async execute(name: string, command: string): Promise<boolean> {
    const lines = await this.proxy.runUntil(
      `e2eexec ${name} ${command}`,
      /E2E (EXECUTED|ERROR)/,
      3000,
    );
    const parsed = lines
      .map((line) => parseHelperLine(line))
      .find((line) => line?.tag === "EXECUTED");
    return parsed?.fields["handled"] === "true";
  }

  async stop(): Promise<void> {
    await this.quitBots();
    await this.proxy.stop().catch(() => undefined);
    await Promise.all(
      Object.values(this.backends).map((backend) => backend.stop().catch(() => undefined)),
    );
    await sleep(200);
  }
}
