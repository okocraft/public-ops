import { createHash } from "node:crypto";
import mineflayer, { type Bot } from "mineflayer";
import { sleep } from "./text.ts";

export interface ReceivedMessage {
  readonly at: number;
  /** Plain text as the client renders it. */
  readonly text: string;
  /** Translation key of the root component, e.g. `death.attack.genericKill`. */
  readonly translate: string | undefined;
}

export interface ReceivedPacket {
  readonly at: number;
  readonly name: string;
  readonly data: unknown;
}

/** The login was refused (the proxy or the server kicked the bot before it spawned). */
export class JoinRefused extends Error {
  /** The kick reason as plain text (the text of the chat component; a translatable one gives its key). */
  readonly reason: string;
  /** The kick reason as the server sent it (a JSON chat component). */
  readonly raw: string;

  constructor(username: string, reason: unknown) {
    const raw = typeof reason === "string" ? reason : JSON.stringify(reason);
    const text = plainText(raw);
    super(`${username} was refused: ${text}`);
    this.reason = text;
    this.raw = raw;
  }
}

/** The visible text of a JSON chat component, or the input when it is not JSON. */
export function plainText(json: string): string {
  const flatten = (node: unknown): string => {
    if (typeof node === "string") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(flatten).join("");
    }
    if (typeof node === "object" && node !== null) {
      const component = node as { text?: unknown; translate?: unknown; extra?: unknown };
      const own =
        typeof component.text === "string"
          ? component.text
          : typeof component.translate === "string"
            ? component.translate
            : "";
      return own + (component.extra === undefined ? "" : flatten(component.extra));
    }
    return "";
  };
  try {
    return flatten(JSON.parse(json));
  } catch {
    return json;
  }
}

export interface TestBotOptions {
  readonly username: string;
  /** Client protocol version. See {@link chooseClientVersion}. */
  readonly version: string;
  readonly port?: number;
  /** Packet names (regular expression) to keep in {@link TestBot.packets}. */
  readonly recordPackets?: RegExp;
  /** Respawn automatically after dying. */
  readonly autoRespawn?: boolean;
  /** Client locale sent to the server (default `en_US`), e.g. `ja_JP` for locale-dependent messages. */
  readonly locale?: string;
}

/** What `E2eEnv.join` and `Scenario.bots` accept: a bare name, or a name with per-bot options. */
export type BotSpec = string | Omit<TestBotOptions, "version" | "port">;

/** Packets recorded by default: death screen data and container/merchant windows. */
export const DEFAULT_RECORDED_PACKETS = /combat|death|open_window|open_screen|trade|close_window/i;

/**
 * Picks the client version for a server version. mineflayer supports a limited list of versions.
 * When the server is newer, the newest supported client is used and `needsTranslation` is true:
 * the server must then run ViaVersion + ViaBackwards, and the report MUST state this limitation.
 */
export function chooseClientVersion(
  serverVersion: string,
  supported: readonly string[] = mineflayer.testedVersions,
): { version: string; needsTranslation: boolean } {
  if (supported.includes(serverVersion)) {
    return { version: serverVersion, needsTranslation: false };
  }
  const newest = supported.at(-1);
  if (newest === undefined) {
    throw new Error("mineflayer reports no supported versions.");
  }
  return { version: newest, needsTranslation: true };
}

export interface RawClient {
  on(event: "packet", listener: (data: unknown, meta: { name: string }) => void): void;
  write: (name: string, params: unknown) => void;
}

/** A `sound_effect` packet. `id` is the client's registry id: learn the id of a sound with `E2eEnv.learnSound`. */
export interface SoundEvent {
  readonly at: number;
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly volume: number;
  readonly pitch: number;
}

/** A `world_particles` packet. */
export interface ParticleEvent {
  readonly at: number;
  /** The particle name as the client names it, such as `heart`. */
  readonly type: string;
  readonly amount: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** What a bot received; see {@link TestBot.received}. It serializes as plain data for evidence. */
export interface ReceivedSummary {
  readonly messages: string[];
  particles(type: string): number;
  sounds(id: number): number;
  packets(name: string): number;
  toJSON(): unknown;
}

function countBy(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** The face of a block a player clicks. */
export type BlockFace = "down" | "up" | "north" | "south" | "west" | "east";

const FACES: Readonly<
  Record<BlockFace, { direction: number; cursor: readonly [number, number, number] }>
> = {
  down: { direction: 0, cursor: [0.5, 0, 0.5] },
  up: { direction: 1, cursor: [0.5, 1, 0.5] },
  north: { direction: 2, cursor: [0.5, 0.5, 0] },
  south: { direction: 3, cursor: [0.5, 0.5, 1] },
  west: { direction: 4, cursor: [0, 0.5, 0.5] },
  east: { direction: 5, cursor: [1, 0.5, 0.5] },
};

/**
 * The `block_place` packet of a right-click on a face of the block at the position, as a client
 * sends it (the click point is the middle of the face). Exported for tests.
 */
export function blockPlacePacket(
  position: { x: number; y: number; z: number },
  face: BlockFace,
  sequence: number,
  offHand = false,
): Record<string, unknown> {
  const { direction, cursor } = FACES[face];
  return {
    hand: offHand ? 1 : 0,
    location: position,
    direction,
    cursorX: cursor[0],
    cursorY: cursor[1],
    cursorZ: cursor[2],
    insideBlock: false,
    sequence,
    worldBorderHit: false,
  };
}

/**
 * The `block_dig` packet that starts breaking the block at the position (what a left click on it
 * sends; in creative mode the block breaks at once). Exported for tests.
 */
export function blockDigPacket(
  position: { x: number; y: number; z: number },
  face: BlockFace,
  sequence: number,
): Record<string, unknown> {
  return { status: 0, location: position, face: FACES[face].direction, sequence };
}

/** The weather levels a client was told: 0 (clear) to 1 (full). */
export interface WeatherLevels {
  rain: number;
  thunder: number;
}

/**
 * Remembers the rain and thunder levels the server tells the client (`game_state_change`).
 * mineflayer's own `rainState` is not typed and is reset by the start/stop packets that Paper sends
 * even when the level a plugin sets stays frozen, so the level itself is tracked here.
 */
export function trackWeather(client: Pick<RawClient, "on">): WeatherLevels {
  const levels: WeatherLevels = { rain: 0, thunder: 0 };
  client.on("packet", (data, meta) => {
    if (meta.name !== "game_state_change") {
      return;
    }
    const change = data as { reason?: string; gameMode?: number };
    if (change.reason === "rain_level_change") {
      levels.rain = change.gameMode ?? 0;
    } else if (change.reason === "thunder_level_change") {
      levels.thunder = change.gameMode ?? 0;
    }
  });
  return levels;
}

/** The name of an item with its namespace and components removed: `minecraft:stone[...]` gives `stone`. */
export function itemName(item: string): string {
  return item.replace(/^minecraft:/, "").replace(/\[.*$/, "");
}

/** What a bot holds or carries: the item's name (`stone`) and the size of the stack. */
export interface ItemStack {
  readonly name: string;
  readonly count: number;
}

/** The UUID an offline-mode server gives a player name (the test server runs offline). */
export function offlineUuid(name: string): string {
  const bytes = createHash("md5").update(`OfflinePlayer:${name}`).digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x30;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A real Minecraft protocol client that records what the server sends. */
export class TestBot {
  readonly username: string;
  readonly messages: ReceivedMessage[] = [];
  readonly packets: ReceivedPacket[] = [];
  readonly #options: TestBotOptions;
  #bot: Bot | null = null;
  #sequence = 1000;
  #weather: WeatherLevels = { rain: 0, thunder: 0 };
  #death: DeathTracker = { died: false, reset: () => undefined };
  #rotating = false;

  constructor(options: TestBotOptions) {
    this.username = options.username;
    this.#options = options;
  }

  /**
   * The sounds the bot received (needs `recordPackets` to match `sound_effect`). Coordinates are in
   * blocks; the protocol sends them multiplied by 8.
   */
  get sounds(): SoundEvent[] {
    return this.packets
      .filter((packet) => packet.name === "sound_effect")
      .map((packet) => {
        const data = packet.data as {
          sound: { soundId: number };
          x: number;
          y: number;
          z: number;
          volume: number;
          pitch: number;
        };
        return {
          at: packet.at,
          id: data.sound.soundId,
          x: data.x / 8,
          y: data.y / 8,
          z: data.z / 8,
          volume: data.volume,
          pitch: data.pitch,
        };
      });
  }

  /** The particles the bot received (needs `recordPackets` to match `world_particles`). */
  get particles(): ParticleEvent[] {
    return this.packets
      .filter((packet) => packet.name === "world_particles")
      .map((packet) => {
        const data = packet.data as {
          particle: { type: string };
          amount: number;
          x: number;
          y: number;
          z: number;
        };
        return {
          at: packet.at,
          type: data.particle.type,
          amount: data.amount,
          x: data.x,
          y: data.y,
          z: data.z,
        };
      });
  }

  /**
   * What the bot received since the last `clear`, ready for evidence: the plain texts of the chat,
   * and counters for the recorded packets (the bot must record the matching packets).
   */
  received(): ReceivedSummary {
    const particles = this.particles;
    const sounds = this.sounds;
    const packets = this.packets;
    return {
      messages: this.messages.map((message) => message.text),
      particles: (type) => particles.filter((particle) => particle.type === type).length,
      sounds: (id) => sounds.filter((sound) => sound.id === id).length,
      packets: (name) => packets.filter((packet) => packet.name === name).length,
      toJSON: () => ({
        messages: this.messages.map((message) => message.text),
        particles: Object.fromEntries(countBy(particles.map((particle) => particle.type))),
        sounds: Object.fromEntries(countBy(sounds.map((sound) => String(sound.id)))),
      }),
    };
  }

  /** How many things the bot has received since `clear`: changes whenever anything arrives. */
  get activity(): number {
    return this.messages.length + this.packets.length;
  }

  /** The entity id of another player as this bot sees them (the target of `useEntity`). */
  entityIdOf(name: string): number {
    const id = this.raw.players[name]?.entity?.id;
    if (id === undefined) {
      throw new Error(`${this.username} cannot see ${name}. Are they close enough?`);
    }
    return id;
  }

  /**
   * Test seam: a bot around an already connected mineflayer bot, so that the player actions can be
   * tested with a fake. It only wires the movement filter and the death tracking (not the message
   * and packet recording or the weather); the connection logic of {@link join} is not run.
   */
  static attach(username: string, bot: Bot): TestBot {
    const testBot = new TestBot({ username, version: "test" });
    testBot.#bot = bot;
    testBot.#death = trackDeath(bot);
    testBot.#filterMovement();
    return testBot;
  }

  /** Installs the filter that drops the bot's own movement packets (see {@link suppressMovement}). */
  #filterMovement(): void {
    suppressMovement(this.#client, () => this.#rotating);
  }

  /** The underlying mineflayer bot, for interactions the wrapper does not cover. */
  get raw(): Bot {
    if (this.#bot === null) {
      throw new Error(`${this.username} has not joined.`);
    }
    return this.#bot;
  }

  async join(timeoutMs = 60_000): Promise<void> {
    const bot = mineflayer.createBot({
      host: "127.0.0.1",
      port: this.#options.port ?? 25565,
      username: this.username,
      auth: "offline",
      version: this.#options.version,
    });
    this.#bot = bot;
    // oxlint-disable-next-line no-underscore-dangle -- mineflayer only exposes the raw protocol client as `_client`
    const client = bot._client as unknown as RawClient;
    const recorded = this.#options.recordPackets ?? DEFAULT_RECORDED_PACKETS;

    this.#weather = trackWeather(client);
    this.#death = trackDeath(bot);
    bot.once("login", () => {
      bot.physicsEnabled = false;
      this.#filterMovement();
    });
    bot.on("message", (message) => {
      const json = message.json as { translate?: unknown } | undefined;
      this.messages.push({
        at: Date.now(),
        text: message.toString(),
        translate: typeof json?.translate === "string" ? json.translate : undefined,
      });
    });
    client.on("packet", (data, meta) => {
      if (recorded.test(meta.name)) {
        this.packets.push({ at: Date.now(), name: meta.name, data: structuredClone(data) });
      }
    });
    if (this.#options.autoRespawn ?? true) {
      bot.on("death", () => {
        setTimeout(() => bot.respawn(), 300);
      });
    }
    bot.on("error", (error) => console.error(`[bot ${this.username}] ${error.message}`));
    bot.on("kicked", (reason) =>
      console.error(`[bot ${this.username}] kicked: ${JSON.stringify(reason)}`),
    );

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.username} did not spawn`)),
        timeoutMs,
      );
      bot.once("spawn", () => {
        clearTimeout(timer);
        resolve();
      });
      // A server that refuses the login says why; do not wait for the timeout.
      bot.once("kicked", (reason) => {
        clearTimeout(timer);
        reject(new JoinRefused(this.username, reason));
      });
    });
    if (this.#options.locale !== undefined) {
      // `locale` is accepted at runtime but missing from mineflayer's `GameSettings` type
      await bot.setSettings({ locale: this.#options.locale } as never);
    }
    await sleep(500);
  }

  /**
   * Right-clicks an entity with an explicit sneaking flag. mineflayer's `activateEntity` always
   * sends `sneaking: false`, which turns sneak-dependent interactions into silent no-ops.
   * Use this for plugins that treat sneak + right-click differently.
   */
  useEntity(entityId: number, options: { sneaking?: boolean; offHand?: boolean } = {}): void {
    this.#client.write("use_entity", {
      target: entityId,
      mouse: 0,
      hand: options.offHand === true ? 1 : 0,
      sneaking: options.sneaking ?? false,
      location: { x: 0, y: 0, z: 0 }, // required by the protocol serializer; unused for a plain interact
    });
  }

  get #client(): RawClient {
    // oxlint-disable-next-line no-underscore-dangle -- mineflayer only exposes the raw protocol client as `_client`
    return this.raw._client as unknown as RawClient;
  }

  /**
   * Breaks the block at the given position as this player (a real `PlayerActionPacket`, so plugins
   * see a `BlockBreakEvent`; console `setblock` does not). The bot needs to be within reach and in
   * creative mode for the break to be instant (`gamemode creative <name>`); movement is disabled,
   * so teleport the bot next to the block first.
   */
  async dig(x: number, y: number, z: number, timeoutMs = 5000): Promise<void> {
    // The position type comes from the bot's own position, so the package needs no `vec3` dependency.
    const here = this.raw.entity.position;
    const block = this.raw.blockAt(here.offset(x - here.x, y - here.y, z - here.z));
    if (block === null) {
      throw new Error(`${this.username} does not see the block at ${x} ${y} ${z}.`);
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Stop digging, or the bot would still be mid-dig when the scenario goes on.
        this.raw.stopDigging();
        reject(
          new Error(`${this.username} did not finish breaking ${block.name} at ${x} ${y} ${z}.`),
        );
      }, timeoutMs);
    });
    try {
      await Promise.race([this.raw.dig(block, true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The rain level the server last told this client: 0 (clear) to 1 (full rain), 0 until it was
   * told something. It survives `clear()`, unlike the recorded packets.
   */
  get rainLevel(): number {
    return this.#weather.rain;
  }

  /** The thunder level the server last told this client; see {@link rainLevel}. */
  get thunderLevel(): number {
    return this.#weather.thunder;
  }

  /** The block the bot stands in, as the client knows it (the floor of its position). */
  get blockPosition(): { x: number; y: number; z: number } {
    const { x, y, z } = this.raw.entity.position;
    return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
  }

  /** The stack in the main hand, or `null` when the hand is empty. */
  get heldItem(): ItemStack | null {
    const item = this.raw.heldItem;
    return item === null ? null : { name: item.name, count: item.count };
  }

  /** How many of an item (`stone`, `minecraft:stone`) the bot carries, in all stacks. */
  inventoryCount(item: string): number {
    const name = itemName(item);
    return this.raw.inventory
      .items()
      .filter((stack) => stack.name === name)
      .reduce((sum, stack) => sum + stack.count, 0);
  }

  /** Puts the first stack of an item into the main hand (what a player does with the hotbar). */
  async hold(item: string): Promise<void> {
    const name = itemName(item);
    const stack = this.raw.inventory.items().find((candidate) => candidate.name === name);
    if (stack === undefined) {
      throw new Error(`${this.username} has no ${name} to hold. Give it with env.give first.`);
    }
    await this.raw.equip(stack, "hand");
  }

  /**
   * Right-clicks a face of the block at the position (default: the top), as a client does to place
   * the held block against it, to use the held item on it or to open it. Clicking an air block
   * sends the same packet; whether the server accepts it is the server's decision. The bot must be
   * within reach. Returns once the packet is sent: wait with `env.act`.
   */
  rightClickBlock(
    x: number,
    y: number,
    z: number,
    options: { face?: BlockFace; offHand?: boolean } = {},
  ): void {
    this.#client.write(
      "block_place",
      blockPlacePacket({ x, y, z }, options.face ?? "up", ++this.#sequence, options.offHand),
    );
    this.raw.swingArm(options.offHand === true ? "left" : "right");
  }

  /**
   * Left-clicks the block at the position: starts breaking it, and in creative mode (`gamemode
   * creative <name>`) the block breaks at once. Unlike {@link dig} it sends the packet and returns
   * without waiting, so a scenario can send a break and a click in the same moment. The bot must be
   * within reach.
   */
  leftClickBlock(x: number, y: number, z: number, options: { face?: BlockFace } = {}): void {
    this.#client.write(
      "block_dig",
      blockDigPacket({ x, y, z }, options.face ?? "up", ++this.#sequence),
    );
  }

  /** Right-clicks in the air: uses the held item (eats, throws, raises a shield, places a lily pad on water ahead). */
  useHeldItem(): void {
    this.raw.activateItem();
  }

  /**
   * Turns the bot's view towards a point of the world, and tells the server with a `look` packet
   * (mineflayer only turns its own client when the physics, which the harness disables, are off, and
   * the bot's other rotation packets are dropped). A rotation is read by the server from
   * `use_item` (right-click in the air) and from the next look packet, not from a block click.
   */
  async lookAt(x: number, y: number, z: number): Promise<void> {
    const here = this.raw.entity.position;
    await this.raw.lookAt(here.offset(x - here.x, y - here.y, z - here.z), true);
    this.#sendRotation();
  }

  /** Looks straight up, where an arm swing hits no block; the server is told, see {@link lookAt}. */
  async lookUp(): Promise<void> {
    await this.raw.look(0, Math.PI / 2, true);
    this.#sendRotation();
  }

  #sendRotation(): void {
    const { yaw, pitch } = this.raw.entity;
    this.#rotating = true;
    try {
      this.#client.write("look", {
        yaw: (180 / Math.PI) * (Math.PI - yaw),
        pitch: (180 / Math.PI) * -pitch,
        onGround: true,
        flags: { onGround: true, hasHorizontalCollision: false },
      });
    } finally {
      this.#rotating = false;
    }
  }

  /** Swings the main arm (a left click; into the air when nothing is in reach, or after {@link lookUp}). */
  swingArm(): void {
    this.raw.swingArm("right");
  }

  /**
   * Whether this bot died since the last `clear()` (mineflayer's own `death` event, so another
   * player's death broadcast does not count, and it works with any `recordPackets`).
   */
  get died(): boolean {
    return this.#death.died;
  }

  /** Polls until `predicate` holds or `timeoutMs` passes. Returns whether it held. */
  async waitFor(predicate: () => boolean, timeoutMs = 3000, pollMs = 25): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) {
        return true;
      }
      await sleep(pollMs);
    }
    return predicate();
  }

  chat(text: string): void {
    this.raw.chat(text);
  }

  clear(): void {
    this.#death.reset();
    this.messages.length = 0;
    this.packets.length = 0;
  }

  async quit(): Promise<void> {
    this.#bot?.quit();
    await sleep(300);
  }
}

/**
 * mineflayer's movement packets for recent versions can be rejected by the server
 * ("Invalid move player packet"). The bots stay idle, so their own movement packets are dropped.
 * The one answer to a server teleport (`position_look`, sent right after `teleport_confirm`) is
 * kept: until the server has it, it ignores the bot's block placements and other actions, so a
 * click after `env.teleport` would be refused silently and look like a plugin cancelling it.
 * Move bots with server-side teleports (`tp`) instead of walking.
 */
export function suppressMovement(
  client: RawClient,
  /** True while the bot itself sends a rotation on purpose (`lookAt`, `lookUp`): `look` passes then. */
  rotating: () => boolean = () => false,
): void {
  const write = client.write.bind(client);
  const dropped: ReadonlySet<string> = new Set(["position", "position_look", "look", "flying"]);
  // The `packet` event is emitted before the named event that mineflayer answers from, so the
  // count is up to date when its answer is written.
  let unanswered = 0;
  client.on("packet", (_data, meta) => {
    if (meta.name === "position") {
      unanswered++;
    }
  });
  client.write = (name, params) => {
    if (name === "position_look" && unanswered > 0) {
      unanswered--;
      write(name, params);
      return;
    }
    if (name === "look" && rotating()) {
      write(name, params);
      return;
    }
    if (!dropped.has(name)) {
      write(name, params);
    }
  };
}

/** What {@link trackDeath} knows. */
export interface DeathTracker {
  readonly died: boolean;
  reset(): void;
}

/**
 * Remembers whether this bot died (mineflayer's `death` event, whatever packets are recorded). The
 * chat broadcast of another player's death must not count, so the chat is not consulted.
 */
export function trackDeath(bot: Pick<Bot, "on">): DeathTracker {
  let died = false;
  bot.on("death", () => {
    died = true;
  });
  return {
    get died() {
      return died;
    },
    reset: () => {
      died = false;
    },
  };
}
