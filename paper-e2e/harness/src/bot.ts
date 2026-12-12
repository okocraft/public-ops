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

interface RawClient {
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

/** A real Minecraft protocol client that records what the server sends. */
export class TestBot {
  readonly username: string;
  readonly messages: ReceivedMessage[] = [];
  readonly packets: ReceivedPacket[] = [];
  readonly #options: TestBotOptions;
  #bot: Bot | null = null;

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

    bot.once("login", () => {
      bot.physicsEnabled = false;
      suppressMovement(client);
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
 * ("Invalid move player packet"). The bots stay idle, so movement packets are dropped after the
 * teleport handshake. Move bots with server-side teleports (`tp`) instead of walking.
 */
function suppressMovement(client: RawClient): void {
  const write = client.write.bind(client);
  const dropped: ReadonlySet<string> = new Set(["position", "position_look", "look", "flying"]);
  let answeredFirstTeleport = false;
  client.write = (name, params) => {
    if (name === "position_look" && !answeredFirstTeleport) {
      answeredFirstTeleport = true;
      write(name, params);
      return;
    }
    if (!dropped.has(name)) {
      write(name, params);
    }
  };
}
