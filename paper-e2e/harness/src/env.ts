import { JoinRefused, TestBot, type BotSpec } from "./bot.ts";
import { parseHelperLine, toPosition, type HelperLine, type PlayerPosition } from "./helper-log.ts";
import { permissionCommand, runLuckPerms, type PermissionValue } from "./permissions.ts";
import { PaperServer, type PaperServerOptions } from "./paper.ts";
import { sleep } from "./text.ts";

export interface E2eEnvOptions {
  readonly server: PaperServerOptions;
  /** Client version for bots; see `chooseClientVersion`. */
  readonly clientVersion: string;
  /** Extra paths (relative to the server directory) to delete when starting from a clean state. */
  readonly resetPaths?: readonly string[];
  /** Packet names (regular expression) recorded for bots that do not set their own `recordPackets`. */
  readonly recordPackets?: RegExp;
  /** Port of this server and its bots. The runners always set it (a free port); 25565 applies only to an environment built by hand. */
  readonly port?: number;
}

/**
 * What every environment shares: the bots, and the helper plugin's console of the server the bots
 * connect to. {@link E2eEnv} is a Paper server; {@link ProxyEnv} is a Velocity proxy.
 */
export abstract class BotEnv {
  readonly bots: Record<string, TestBot> = {};
  protected readonly clientVersion: string;
  protected readonly recordPackets: RegExp | undefined;
  protected readonly botPort: number;

  protected constructor(options: {
    clientVersion: string;
    recordPackets?: RegExp | undefined;
    port?: number | undefined;
  }) {
    this.clientVersion = options.clientVersion;
    this.recordPackets = options.recordPackets;
    this.botPort = options.port ?? 25565;
  }

  /** Every server log of the environment: the server, or the proxy and its backends. */
  abstract get logs(): readonly PaperServer[];

  /**
   * Clears what the bots received, runs the action, waits for `until` (default: nothing in
   * particular) and then until the environment is quiet. Returns whether `until` held. Use it
   * instead of "act, sleep, read": the observation window ends when the game stops sending.
   */
  async act(
    action: () => void | Promise<void>,
    options: { until?: () => boolean; timeoutMs?: number } = {},
  ): Promise<boolean> {
    this.clearAll();
    await action();
    const held =
      options.until === undefined
        ? true
        : await this.waitUntil(options.until, options.timeoutMs ?? 3000, 25);
    await this.settle();
    return held;
  }

  /**
   * Waits until no bot has received anything and no server has logged anything for `quietMs`
   * (default 300), but at most `maxMs` (default 3000).
   */
  async settle(options: { quietMs?: number; maxMs?: number } = {}): Promise<void> {
    const quietMs = options.quietMs ?? 300;
    const deadline = Date.now() + (options.maxMs ?? 3000);
    const signature = (): string =>
      [
        ...Object.values(this.bots).map((bot) => bot.activity),
        ...this.logs.map((log) => log.lines.length),
      ].join(",");
    let last = signature();
    let since = Date.now();
    while (Date.now() < deadline && Date.now() - since < quietMs) {
      await sleep(25);
      const now = signature();
      if (now !== last) {
        last = now;
        since = Date.now();
      }
    }
  }

  /** The console that the helper commands run on: the server (or proxy) the bots connect to. */
  protected abstract get console(): PaperServer;

  /** Connects bots. A bare name uses the defaults; an object sets per-bot options. */
  async join(...specs: BotSpec[]): Promise<void> {
    for (const spec of specs) {
      const options = typeof spec === "string" ? { username: spec } : spec;
      const defaults =
        this.recordPackets === undefined ? {} : { recordPackets: this.recordPackets };
      const bot = new TestBot({
        ...defaults,
        ...options,
        version: this.clientVersion,
        port: this.botPort,
      });
      await bot.join();
      this.bots[options.username] = bot;
    }
    await sleep(2500); // let chunks and sessions settle
  }

  /**
   * Tries to connect a bot and reports the outcome instead of throwing when the login is refused
   * (for a plugin that denies logins). On success the bot is available as `env.bot(name)`.
   */
  async tryJoin(spec: BotSpec): Promise<{ joined: true } | { joined: false; reason: string }> {
    try {
      await this.join(spec);
      return { joined: true };
    } catch (error) {
      if (error instanceof JoinRefused) {
        return { joined: false, reason: error.reason };
      }
      throw error;
    }
  }

  bot(name: string): TestBot {
    const bot = this.bots[name];
    if (bot === undefined) {
      throw new Error(`Bot ${name} has not joined.`);
    }
    return bot;
  }

  clearAll(): void {
    for (const bot of Object.values(this.bots)) {
      bot.clear();
    }
  }

  /** Sends a chat message or slash command as a bot and returns the plain texts it receives. */
  async say(name: string, text: string, waitMs = 1000): Promise<string[]> {
    const bot = this.bot(name);
    bot.clear();
    bot.chat(text);
    await sleep(waitMs);
    return bot.messages.map((message) => message.text);
  }

  /**
   * Sends a chat message or command as a bot and returns the plain texts it received, as soon as a
   * message matches `until` (or after `timeoutMs`). Use it for "the bot must receive X" checks;
   * "the bot must not receive X" checks still need {@link say}'s fixed window plus a control.
   */
  async sayUntil(name: string, text: string, until: RegExp, timeoutMs = 3000): Promise<string[]> {
    const bot = this.bot(name);
    bot.clear();
    bot.chat(text);
    await bot.waitFor(() => bot.messages.some((message) => until.test(message.text)), timeoutMs);
    await sleep(100); // let messages that follow the match arrive
    return bot.messages.map((message) => message.text);
  }

  /**
   * Runs a helper plugin command and returns the structured `E2E` lines it printed. Returns as
   * soon as the first helper line appears; `timeoutMs` only matters for a command that prints none.
   */
  async helper(command: string, timeoutMs = 1500): Promise<HelperLine[]> {
    const lines = await this.console.runUntil(command, /\bE2E [A-Z0-9_]+/, timeoutMs);
    return lines.flatMap((line) => {
      const parsed = parseHelperLine(line);
      return parsed === null ? [] : [parsed];
    });
  }

  /**
   * Polls an asynchronous condition (for example `async () => (await env.count(...)) === 0`) until
   * it holds or `timeoutMs` passes, and returns whether it held. Prefer it to a fixed sleep for
   * "must happen" checks; it returns as soon as the condition holds.
   */
  async waitUntil(
    condition: () => boolean | Promise<boolean>,
    timeoutMs = 5000,
    pollMs = 200,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await condition()) {
        return true;
      }
      await sleep(pollMs);
    }
    return await condition();
  }

  protected async quitBots(): Promise<void> {
    for (const bot of Object.values(this.bots)) {
      await bot.quit();
    }
    for (const name of Object.keys(this.bots)) {
      delete this.bots[name];
    }
  }
}

/** A running Paper test server plus the bots connected to it. */
export class E2eEnv extends BotEnv {
  readonly server: PaperServer;
  readonly #options: E2eEnvOptions;

  constructor(options: E2eEnvOptions) {
    super({
      clientVersion: options.clientVersion,
      recordPackets: options.recordPackets,
      port: options.port,
    });
    this.#options = options;
    this.server = new PaperServer({
      ...options.server,
      properties: { ...options.server.properties, "server-port": String(options.port ?? 25565) },
    });
  }

  protected get console(): PaperServer {
    return this.server;
  }

  get logs(): readonly PaperServer[] {
    return [this.server];
  }

  /**
   * Puts the players next to the first one. Returns when the server has moved them and the clients
   * have taken the new position.
   */
  async gather(...names: string[]): Promise<void> {
    const [first, ...others] = names;
    if (first === undefined) {
      return;
    }
    for (const name of others) {
      await this.server.runUntil(`tp ${name} ${first}`, /Teleported|No entity|Invalid/, 3000);
    }
    await this.settle();
  }

  /** Starts the server. With `fresh`, worlds and `resetPaths` are deleted first. */
  async start(
    options: {
      fresh?: boolean;
      setupCommands?: readonly string[];
      /** Files to write (path relative to the server directory) before the server starts. */
      files?: Readonly<Record<string, string>>;
    } = {},
  ): Promise<void> {
    if (options.fresh ?? true) {
      this.server.reset(this.#options.resetPaths);
    }
    this.server.writeFiles(options.files ?? {});
    await this.server.start();
    for (const command of options.setupCommands ?? []) {
      this.server.command(command);
      await sleep(300);
    }
  }

  /**
   * Teleports a player. Integer coordinates put the player at the block center (`+0.5`). With
   * `world` (for example `minecraft:the_nether`) the player moves to that dimension.
   */
  async teleport(
    name: string,
    x: number,
    y: number,
    z: number,
    options: { world?: string; waitMs?: number } = {},
  ): Promise<void> {
    const command = `tp ${name} ${x} ${y} ${z}`;
    await this.server.runUntil(
      options.world === undefined ? command : `execute in ${options.world} run ${command}`,
      /Teleported|No entity|Invalid/,
      options.waitMs ?? 3000,
    );
    await sleep(300); // the client needs a moment to take the new position
  }

  /** Runs a console command in another dimension and returns the log lines printed within `waitMs`. */
  async inWorld(world: string, command: string, waitMs = 600): Promise<string[]> {
    return this.server.run(`execute in ${world} run ${command}`, waitMs);
  }

  /**
   * Places a block through the console (`setblock`). The chunk must be loaded (`forceload add`).
   * `mode` `destroy` breaks the old block with drops; neither mode fires a player block event, so a
   * plugin that listens to `BlockBreakEvent` is not triggered. Returns the server's answer.
   */
  async setBlock(
    x: number,
    y: number,
    z: number,
    block: string,
    options: { world?: string; mode?: "replace" | "destroy" | "keep" } = {},
  ): Promise<string[]> {
    const command = `setblock ${x} ${y} ${z} ${block} ${options.mode ?? "replace"}`;
    return this.server.runUntil(
      options.world === undefined ? command : `execute in ${options.world} run ${command}`,
      /Changed the block|Could not set|not loaded|outside of the world/,
    );
  }

  /** Fills a cuboid through the console (`fill`). Same rules as {@link setBlock}. */
  async fill(
    from: readonly [number, number, number],
    to: readonly [number, number, number],
    block: string,
    options: { world?: string; mode?: "replace" | "destroy" | "keep" | "hollow" | "outline" } = {},
  ): Promise<string[]> {
    const command = `fill ${from.join(" ")} ${to.join(" ")} ${block} ${options.mode ?? "replace"}`;
    return this.server.runUntil(
      options.world === undefined ? command : `execute in ${options.world} run ${command}`,
      /Successfully filled|Could not|not loaded|outside of the world|No blocks/,
    );
  }

  /**
   * Plays a sound to a bot through the helper plugin (the Adventure API, as plugins do) and returns
   * the registry id the client receives, so that later `bot.sounds` can be recognized:
   * `sound.id === await env.learnSound("Alice", "minecraft:entity.cat.purr")`. The client's
   * registry data is not reliable for recent versions and the ids differ between protocol versions;
   * learning the id from the server avoids both problems. (`/playsound` does not work for this: it
   * sends the sound by name.) The bot has to record `sound_effect` packets (`recordPackets`).
   */
  async learnSound(player: string, key: string): Promise<number> {
    const bot = this.bot(player);
    const before = bot.sounds.length;
    this.server.command(`e2esound ${player} ${key}`);
    const arrived = await bot.waitFor(() => bot.sounds.length > before, 3000);
    const sound = bot.sounds[before];
    if (!arrived || sound === undefined) {
      throw new Error(
        `${player} did not receive ${key}. Does its recordPackets match sound_effect, and is the name right?`,
      );
    }
    return sound.id;
  }

  /**
   * Sets a permission of one player through LuckPerms (declare `"dependencies": ["luckperms"]` in the
   * config): `true`/`false` set the node, `unset` removes it. Resolves with the lines LuckPerms printed
   * once it has answered; throws when it does not (see {@link runLuckPerms}). Test permissions with this,
   * not with `op`. The change may need a moment to apply to an online player: wait for the effect.
   */
  async permission(name: string, node: string, value: PermissionValue): Promise<string[]> {
    return await runLuckPerms(this.server, permissionCommand("lp", `user ${name}`, node, value));
  }

  /** Grants a permission node to every player (LuckPerms' default group); see {@link permission}. */
  async grant(node: string): Promise<string[]> {
    return await runLuckPerms(this.server, permissionCommand("lp", "group default", node, "true"));
  }

  /** Takes a node away from the default group again, after {@link grant}. */
  async revoke(node: string): Promise<string[]> {
    return await runLuckPerms(this.server, permissionCommand("lp", "group default", node, "unset"));
  }

  /**
   * Counts the blocks of `material` (for example `oak_leaves`) in a cuboid of the first world, or
   * of `world` (its name, for example `world_nether`). The cuboid may hold at most 1,000,000 blocks.
   */
  async count(
    material: string,
    from: readonly [number, number, number],
    to: readonly [number, number, number],
    world?: string,
  ): Promise<number> {
    const lines = await this.helper(
      `e2ecount ${material} ${from.join(" ")} ${to.join(" ")}${world === undefined ? "" : ` ${world}`}`,
    );
    const line = lines.find((l) => l.tag === "COUNT");
    if (line === undefined) {
      throw new Error(`e2ecount ${material} answered ${JSON.stringify(lines)}`);
    }
    return Number(line.fields["value"]);
  }

  async position(name: string): Promise<PlayerPosition | null> {
    const lines = await this.helper(`e2epos ${name}`);
    for (const line of lines) {
      const position = toPosition(line);
      if (position?.player === name) {
        return position;
      }
    }
    return null;
  }

  async stop(): Promise<void> {
    await this.quitBots();
    await this.server.stop();
  }
}
