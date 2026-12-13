import { stripAnsi } from "./text.ts";

/** A structured line written by the E2E helper plugin: `E2E <TAG> key=value key=value`. */
export interface HelperLine {
  readonly tag: string;
  readonly fields: Readonly<Record<string, string>>;
}

const HELPER_PATTERN = /\bE2E ([A-Z0-9_]+)((?: [A-Za-z0-9_]+=\S*)*)\s*$/;

export function parseHelperLine(line: string): HelperLine | null {
  const match = HELPER_PATTERN.exec(stripAnsi(line));
  if (match === null) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const pair of (match[2] ?? "").trim().split(" ")) {
    const index = pair.indexOf("=");
    if (index > 0) {
      fields[pair.slice(0, index)] = pair.slice(index + 1);
    }
  }
  return { tag: match[1] ?? "", fields };
}

export interface PlayerPosition {
  readonly player: string;
  readonly world: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The vehicle the player is riding, or `null`. */
  readonly vehicle: string | null;
}

export function toPosition(line: HelperLine): PlayerPosition | null {
  if (line.tag !== "POS") {
    return null;
  }
  const { player, world, x, y, z, vehicle } = line.fields;
  if (player === undefined || world === undefined) {
    return null;
  }
  const [px, py, pz] = [Number(x), Number(y), Number(z)];
  if (![px, py, pz].every(Number.isFinite)) {
    return null;
  }
  return {
    player,
    world,
    x: px,
    y: py,
    z: pz,
    vehicle: vehicle === undefined || vehicle === "none" ? null : vehicle,
  };
}

/** One call of an event the helper plugin listens to (`e2elisten`), after every other listener ran. */
export interface HelperEvent {
  /** The simple class name of the event, such as `PortalCreateEvent`. */
  readonly name: string;
  /** Whether the event was cancelled, or `null` for an event that cannot be cancelled. */
  readonly cancelled: boolean | null;
  /** The player behind the event, when it has one. */
  readonly player: string | null;
  /** The type of the entity behind the event (`PLAYER`, `PHANTOM`), when it has one and it is not a player event. */
  readonly entity: string | null;
  /** The world of the event as a namespaced key, such as `minecraft:overworld`. */
  readonly world: string | null;
  /** The reason the event reports, such as the portal create reason or the teleport cause (`NETHER_PAIR`). */
  readonly reason: string | null;
}

/** Converts an `EVENT` line; `null` for any other line. */
export function toEvent(line: HelperLine): HelperEvent | null {
  if (line.tag !== "EVENT" || line.fields["name"] === undefined) {
    return null;
  }
  const { name, cancelled, player, entity, world, reason } = line.fields;
  return {
    name: name ?? "",
    cancelled: cancelled === undefined ? null : cancelled === "true",
    player: player ?? null,
    entity: entity ?? null,
    world: world ?? null,
    reason: reason ?? null,
  };
}

/** The events of one name logged in these log lines (all names when `name` is omitted), in order. */
export function parseEvents(lines: readonly string[], name?: string): HelperEvent[] {
  return lines.flatMap((line) => {
    const parsed = parseHelperLine(line);
    const event = parsed === null ? null : toEvent(parsed);
    return event === null || (name !== undefined && event.name !== name) ? [] : [event];
  });
}
