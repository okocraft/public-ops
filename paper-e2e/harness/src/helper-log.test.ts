import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEvents, parseHelperLine, toEvent, toPosition } from "./helper-log.ts";

describe("parseHelperLine", () => {
  it("parses a tagged line with fields", () => {
    const line =
      "[12:00:00 INFO]: [E2EHelper] E2E POS player=N world=minecraft:overworld x=1.50 y=-60.00 z=2.50 vehicle=none";
    const parsed = parseHelperLine(line);
    assert.equal(parsed?.tag, "POS");
    assert.equal(parsed?.fields["world"], "minecraft:overworld");
  });

  it("ignores ordinary log lines", () => {
    assert.equal(parseHelperLine("[12:00:00 INFO]: Done (3.2s)!"), null);
  });

  it("strips ANSI colours", () => {
    assert.equal(parseHelperLine("\u001b[93mE2E EXISTS id=abc value=true\u001b[0m")?.tag, "EXISTS");
  });
});

describe("toPosition", () => {
  it("converts a POS line", () => {
    const position = toPosition({
      tag: "POS",
      fields: {
        player: "N",
        world: "minecraft:overworld",
        x: "1.5",
        y: "-60",
        z: "2.5",
        vehicle: "none",
      },
    });
    assert.deepEqual(position, {
      player: "N",
      world: "minecraft:overworld",
      x: 1.5,
      y: -60,
      z: 2.5,
      vehicle: null,
    });
  });

  it("rejects malformed numbers", () => {
    assert.equal(
      toPosition({ tag: "POS", fields: { player: "N", world: "w", x: "a", y: "1", z: "2" } }),
      null,
    );
  });
});

describe("events", () => {
  const portal =
    "[12:00:00 INFO]: [E2EHelper] E2E EVENT name=PortalCreateEvent cancelled=true entity=PLAYER player=Alice world=minecraft:the_nether reason=NETHER_PAIR";
  const bare =
    "[12:00:01 INFO]: [E2EHelper] E2E EVENT name=PlayerJoinEvent player=Alice world=minecraft:overworld";

  it("reads the player, the world and the reason", () => {
    assert.deepEqual(parseEvents([portal]), [
      {
        name: "PortalCreateEvent",
        cancelled: true,
        player: "Alice",
        entity: "PLAYER",
        world: "minecraft:the_nether",
        reason: "NETHER_PAIR",
      },
    ]);
  });

  it("leaves out what the event does not have (a line of an older helper has only the name)", () => {
    const old = "[12:00:00 INFO]: [E2EHelper] E2E EVENT name=PortalCreateEvent cancelled=false";
    assert.deepEqual(parseEvents([old]), [
      {
        name: "PortalCreateEvent",
        cancelled: false,
        player: null,
        entity: null,
        world: null,
        reason: null,
      },
    ]);
    assert.equal(parseEvents([bare])[0]?.cancelled, null);
  });

  it("filters by name and ignores other lines", () => {
    const lines = [
      portal,
      bare,
      "[12:00:02 INFO]: Done",
      "E2E POS player=A world=w x=1 y=2 z=3 vehicle=none",
    ];
    assert.equal(parseEvents(lines).length, 2);
    assert.deepEqual(
      parseEvents(lines, "PlayerJoinEvent").map((e) => e.player),
      ["Alice"],
    );
    assert.equal(toEvent({ tag: "POS", fields: {} }), null);
  });
});
