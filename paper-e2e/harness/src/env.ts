import { itemName, JoinRefused, TestBot, type BotSpec } from "./bot.ts";
import {
  parseEvents,
  parseHelperLine,
  toPosition,
  type HelperEvent,
  type HelperLine,
  type PlayerPosition,
} from "./helper-log.ts";
import { permissionCommand, runLuckPerms, type PermissionValue } from "./permissions.ts";
import { PaperServer, type PaperServerOptions } from "./paper.ts";
import { PAPER_SENTINEL, runSetupCommands } from "./setup-commands.ts";
import { sleep } from "./text.ts";
import { vanilla } from "./vanilla.ts";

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

/** The console's answer to a `worldborder` command that took effect (or changed nothing). */
const BORDER_ANSWER = /Set the|Nothing changed/;

/** The console's answers to an `execute if|unless` test: the result, or the error of a block in an unloaded chunk. */
const MATCH_ANSWER = /Test (passed|failed)|That position is not loaded/;

/**
 * Vanilla's answers to `forceload add`. Done: it marked chunks, or marked none because every chunk
 * of the area was already force-loaded ("No chunks were marked for force loading"), which is what
 * the caller wanted. Refused: the area is too large or outside the world, or the command is unknown.
 */
const FORCELOAD_DONE = /Marked (?:\d+ )?chunks?\b|No chunks were marked for force loading/;
/**
 * Vanilla answers only after it has loaded every chunk of the area, so generating a fresh area on a
 * busy runner (scenarios run in parallel) takes far longer than the console's usual 3 seconds.
 */
const FORCELOAD_TIMEOUT_MS = 30_000;
const FORCELOAD_ANSWER = new RegExp(
  `${FORCELOAD_DONE.source}|The specified area is too large|That position is out of this world|Unknown or incomplete command`,
);

/**
 * The position of the middle of a block, as `env.teleport(name, x, y, z)` puts a player there:
 * integer coordinates mean the block centre (`+0.5`) in x and z, and the height stays as given.
 */
export function blockCentre(x: number, y: number, z: number): { x: number; y: number; z: number } {
  return { x: x + 0.5, y, z: z + 0.5 };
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
      await this.server.runUntil(
        vanilla(`tp ${name} ${first}`),
        /Teleported|No entity|Invalid/,
        3000,
      );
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
    await runSetupCommands(this.server, options.setupCommands ?? [], PAPER_SENTINEL);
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
    await this.server.runUntil(
      vanilla(`tp ${name} ${x} ${y} ${z}`, options.world),
      /Teleported|No entity|Invalid/,
      options.waitMs ?? 3000,
    );
    await sleep(300); // the client needs a moment to take the new position
  }

  /** Runs a console command in another dimension and returns the log lines printed within `waitMs`. */
  async inWorld(world: string, command: string, waitMs = 600): Promise<string[]> {
    return this.server.run(`minecraft:execute in ${world} run ${command}`, waitMs);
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
    return this.server.runUntil(
      vanilla(`setblock ${x} ${y} ${z} ${block} ${options.mode ?? "replace"}`, options.world),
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
    return this.server.runUntil(
      vanilla(
        `fill ${from.join(" ")} ${to.join(" ")} ${block} ${options.mode ?? "replace"}`,
        options.world,
      ),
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

  /**
   * Gives a player an item and waits until it is in their inventory. With `replace`, the inventory
   * is emptied first, so the player carries exactly `count` of it afterwards. The player must have
   * joined. Throws when the server refuses the item or it does not arrive.
   */
  async give(
    name: string,
    item: string,
    count = 1,
    options: { replace?: boolean } = {},
  ): Promise<void> {
    const bot = this.bot(name);
    const material = itemName(item);
    if (options.replace === true) {
      await this.server.runUntil(
        vanilla(`clear ${name}`),
        /Removed|No items were found|No player/,
        3000,
      );
      const emptied = await this.waitUntil(() => bot.inventoryCount(material) === 0, 3000, 25);
      if (!emptied) {
        throw new Error(`${name} still carries ${material} after \`clear\`.`);
      }
    }
    const before = bot.inventoryCount(material);
    const answer = await this.server.runUntil(
      vanilla(`give ${name} ${item.includes(":") ? item : `minecraft:${item}`} ${count}`),
      /Gave|No player was found|Unknown|Incorrect|<--\[HERE\]/,
      3000,
    );
    if (!answer.some((line) => /Gave/.test(line))) {
      throw new Error(
        `The server refused to give ${count} ${item} to ${name}: ${answer.join(" | ")}`,
      );
    }
    const arrived = await this.waitUntil(
      () => bot.inventoryCount(material) >= before + count,
      3000,
      25,
    );
    if (!arrived) {
      throw new Error(`${count} ${item} did not arrive in the inventory of ${name}.`);
    }
  }

  /** Gives a player exactly `count` of an item (nothing else) and puts it in their main hand. */
  async hold(name: string, item: string, count = 1): Promise<void> {
    await this.give(name, item, count, { replace: true });
    await this.bot(name).hold(item);
  }

  /** Puts players in spectator mode: no fall or border damage. They still die in the void (see {@link absorb}). */
  spectate(...names: string[]): void {
    for (const name of names) {
      this.server.command(vanilla(`gamemode spectator ${name}`));
    }
  }

  /**
   * Gives players the largest absorption the game allows (1024 health for 1000 seconds). Void
   * damage ignores invulnerability and game modes, spectators included, so a bot that has to
   * survive a while below the world needs this.
   */
  absorb(...names: string[]): void {
    for (const name of names) {
      this.server.command(vanilla(`effect give ${name} minecraft:absorption 1000 255 true`));
    }
  }

  /** The server's own answers to the teleports of a player: the evidence of where a scenario put them. */
  teleportAnswers(name: string): string[] {
    return this.server.lines.filter((line) => line.includes(`Teleported ${name} to `));
  }

  /**
   * Keeps the chunks of an area loaded (`forceload add`): console `setblock` and `fill` refuse
   * unloaded chunks. Coordinates are block coordinates; `world` is a dimension such as `minecraft:the_nether`.
   */
  async forceload(
    from: readonly [number, number],
    to: readonly [number, number],
    options: { world?: string } = {},
  ): Promise<void> {
    const answer = await this.server.runUntil(
      vanilla(`forceload add ${from[0]} ${from[1]} ${to[0]} ${to[1]}`, options.world),
      FORCELOAD_ANSWER,
      FORCELOAD_TIMEOUT_MS,
    );
    if (!answer.some((line) => FORCELOAD_DONE.test(line))) {
      throw new Error(
        `forceload ${from.join(" ")} ${to.join(" ")} was not accepted: ${answer.join(" | ")}`,
      );
    }
  }

  /**
   * Sets the world border of a dimension (default: the overworld, where the console runs): its
   * `size` in blocks and/or its `center` as block coordinates. The centre is sent as `x.0 z.0`: an
   * integer argument of `worldborder center` is block-centred, so `0 0` would put the border at
   * `0.5 0.5`.
   */
  async setWorldBorder(options: {
    size?: number;
    center?: readonly [number, number];
    world?: string;
  }): Promise<void> {
    const commands = [
      ...(options.center === undefined
        ? []
        : [`worldborder center ${options.center[0]}.0 ${options.center[1]}.0`]),
      ...(options.size === undefined ? [] : [`worldborder set ${options.size}`]),
    ];
    for (const command of commands) {
      const answer = await this.server.runUntil(vanilla(command, options.world), BORDER_ANSWER);
      if (!answer.some((line) => BORDER_ANSWER.test(line))) {
        throw new Error(`\`${command}\` was not accepted: ${answer.join(" | ")}`);
      }
    }
  }

  /** The width of the world border of a dimension (default: the overworld), as the server reports it. */
  async worldBorderSize(world?: string): Promise<number> {
    const command = "worldborder get";
    const answer = await this.server.runUntil(vanilla(command, world), /world border is currently/);
    const width = /currently ([\d.]+)/.exec(answer.join("\n"))?.[1];
    if (width === undefined) {
      throw new Error(`\`${command}\` answered ${answer.join(" | ")}`);
    }
    return Number(width);
  }

  /**
   * Starts logging every call of an event class (`org.bukkit.event.world.PortalCreateEvent`), after
   * all other listeners ran. Read the calls with {@link events}.
   */
  async listen(eventClass: string): Promise<void> {
    const lines = await this.helper(`e2elisten ${eventClass}`);
    if (!lines.some((line) => line.tag === "LISTENING")) {
      throw new Error(
        `The helper plugin did not start listening to ${eventClass}: ${JSON.stringify(lines)}`,
      );
    }
  }

  /**
   * The calls of the events started with {@link listen} that the server logged after the log
   * position `since` (take it with `env.server.mark()` before the action), optionally of one event name.
   */
  events(since = 0, name?: string): HelperEvent[] {
    return parseEvents(this.server.since(since), name);
  }

  /**
   * Runs an `execute if ...` / `execute unless ...` command and returns its count: 0 when the test
   * failed, 1 or the `count:` the server reports when it passed. Throws when the server answers
   * neither. Select by coordinates (`@e[x=..,y=..,z=..,distance=..4]`) or `execute in <dimension>`,
   * not `execute at <entity>`: that prints nothing when no entity is found, so a failure cannot be told
   * from a missing answer.
   */
  async matches(command: string, timeoutMs = 3000): Promise<number> {
    const lines = await this.server.runUntil(command, MATCH_ANSWER, timeoutMs, 0);
    const passed = lines.find((line) => line.includes("Test passed"));
    if (passed !== undefined) {
      const count = /count: (\d+)/i.exec(passed)?.[1];
      return count === undefined ? 1 : Number(count);
    }
    // A block test on an unloaded chunk is answered with this error: nothing matches there (yet).
    if (lines.some((line) => /Test failed|That position is not loaded/.test(line))) {
      return 0;
    }
    throw new Error(
      `No answer to \`${command}\`: ${lines.join(" | ")}. \`execute at <entity> if ...\` prints nothing when it fails: select by coordinates instead.`,
    );
  }

  /**
   * Waits until a player stands within `within` blocks (default 4) of a point, in the dimension
   * `world` (default: the overworld, where the console runs). Returns whether it happened in time.
   * The point is given as coordinates, so a miss is a clean "Test failed".
   */
  async waitForPlayerAt(
    name: string,
    at: { x: number; y: number; z: number },
    options: { world?: string; within?: number; timeoutMs?: number } = {},
  ): Promise<boolean> {
    const within = options.within ?? 4;
    return await this.#waitForMatch(
      `if entity @a[name=${name},x=${at.x},y=${at.y},z=${at.z},distance=..${within}]`,
      options,
    );
  }

  /** Waits until the block at a position is the given block (`minecraft:water`); returns whether it did in time. */
  async waitForBlock(
    at: { x: number; y: number; z: number },
    block: string,
    options: { world?: string; timeoutMs?: number } = {},
  ): Promise<boolean> {
    return await this.#waitForMatch(`if block ${at.x} ${at.y} ${at.z} ${block}`, options);
  }

  async #waitForMatch(
    condition: string,
    options: { world?: string; timeoutMs?: number },
  ): Promise<boolean> {
    const command = `minecraft:execute ${options.world === undefined ? "" : `in ${options.world} `}${condition}`;
    return await this.waitUntil(
      async () => (await this.matches(command)) > 0,
      options.timeoutMs ?? 5000,
    );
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
