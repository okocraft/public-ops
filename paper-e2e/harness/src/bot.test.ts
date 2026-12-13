import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import {
  blockDigPacket,
  blockPlacePacket,
  itemName,
  JoinRefused,
  offlineUuid,
  plainText,
  trackWeather,
  suppressMovement,
  TestBot,
  trackDeath,
  type RawClient,
} from "./bot.ts";

describe("plainText", () => {
  it("flattens a chat component", () => {
    assert.equal(
      plainText('{"text":"You are ","extra":[{"text":"banned","color":"red"}]}'),
      "You are banned",
    );
  });

  it("gives the key of a translatable component", () => {
    assert.equal(
      plainText('{"translate":"multiplayer.disconnect.not_whitelisted"}'),
      "multiplayer.disconnect.not_whitelisted",
    );
  });

  it("returns what is not JSON as it is", () => {
    assert.equal(plainText("Server closed"), "Server closed");
  });
});

describe("JoinRefused", () => {
  it("keeps the text and the raw component", () => {
    const refused = new JoinRefused("Bob", '{"color":"red","text":"No permission."}');
    assert.equal(refused.reason, "No permission.");
    assert.equal(refused.raw, '{"color":"red","text":"No permission."}');
  });
});

describe("blockPlacePacket", () => {
  it("clicks the middle of the chosen face", () => {
    const top = blockPlacePacket({ x: 1, y: -61, z: 2 }, "up", 7);
    assert.deepEqual(top, {
      hand: 0,
      location: { x: 1, y: -61, z: 2 },
      direction: 1,
      cursorX: 0.5,
      cursorY: 1,
      cursorZ: 0.5,
      insideBlock: false,
      sequence: 7,
      worldBorderHit: false,
    });
    const east = blockPlacePacket({ x: 0, y: 0, z: 0 }, "east", 8, true);
    assert.deepEqual([east["direction"], east["cursorX"], east["hand"]], [5, 1, 1]);
    assert.equal(blockPlacePacket({ x: 0, y: 0, z: 0 }, "north", 9)["cursorZ"], 0);
  });
});

describe("blockDigPacket", () => {
  it("starts breaking the block, from the chosen face", () => {
    assert.deepEqual(blockDigPacket({ x: 1, y: 2, z: 3 }, "up", 12), {
      status: 0,
      location: { x: 1, y: 2, z: 3 },
      face: 1,
      sequence: 12,
    });
    assert.equal(blockDigPacket({ x: 0, y: 0, z: 0 }, "south", 1)["face"], 3);
  });
});

describe("itemName and offlineUuid", () => {
  it("strips the namespace and the components", () => {
    assert.equal(itemName("minecraft:iron_sword[damage=3]"), "iron_sword");
    assert.equal(itemName("stone"), "stone");
  });

  it("derives the UUID an offline-mode server gives a name", () => {
    assert.equal(offlineUuid("Notch"), "b50ad385-829d-3141-a216-7e7d7539ba7f");
  });
});

/** A client that records what is written to the server, and receives packets as the real one does. */
function fakeClient() {
  const emitter = new EventEmitter();
  const written: string[] = [];
  const client = {
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    write: (name: string) => {
      written.push(name);
    },
  } as unknown as RawClient;
  return { client, written, receive: (name: string) => emitter.emit("packet", {}, { name }) };
}

describe("suppressMovement", () => {
  it("answers every teleport of the server, and only those", () => {
    const { client, written, receive } = fakeClient();
    suppressMovement(client);
    // The join teleport: mineflayer confirms it and answers with its position.
    receive("position");
    client.write("teleport_confirm", {});
    client.write("position_look", {});
    // Its own movement packets are dropped.
    client.write("position", {});
    client.write("look", {});
    client.write("flying", {});
    client.write("position_look", {});
    // A later `tp`: answered again, so the server does not wait for the bot.
    receive("position");
    client.write("teleport_confirm", {});
    client.write("position_look", {});
    // Other packets always pass.
    client.write("block_place", {});
    assert.deepEqual(written, [
      "teleport_confirm",
      "position_look",
      "teleport_confirm",
      "position_look",
      "block_place",
    ]);
  });

  it("answers each teleport once, even when two arrive before the answers", () => {
    const { client, written, receive } = fakeClient();
    suppressMovement(client);
    receive("position");
    receive("position");
    for (let i = 0; i < 4; i++) {
      client.write("position_look", {});
    }
    assert.deepEqual(written, ["position_look", "position_look"]);
  });
});

describe("trackWeather", () => {
  it("remembers the last rain and thunder level, and nothing else", () => {
    const { client, receiveData } = fakeClientWithData();
    const levels = trackWeather(client);
    assert.deepEqual({ ...levels }, { rain: 0, thunder: 0 });
    receiveData("game_state_change", { reason: "rain_level_change", gameMode: 1 });
    receiveData("game_state_change", { reason: "thunder_level_change", gameMode: 0.5 });
    receiveData("game_state_change", { reason: "begin_raining", gameMode: 0 });
    receiveData("position", { reason: "rain_level_change", gameMode: 0.9 });
    assert.deepEqual({ ...levels }, { rain: 1, thunder: 0.5 });
    receiveData("game_state_change", { reason: "rain_level_change", gameMode: 0.1 });
    assert.equal(levels.rain, 0.1);
  });
});

function fakeClientWithData() {
  const emitter = new EventEmitter();
  const client = {
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
  } as unknown as RawClient;
  return {
    client,
    receiveData: (name: string, data: unknown) => emitter.emit("packet", data, { name }),
  };
}

/** A mineflayer bot reduced to what the player actions use; every packet it writes is recorded as it reaches the wire. */
function fakeMineflayer() {
  const wire: { name: string; params: Record<string, unknown> }[] = [];
  const client = new EventEmitter() as EventEmitter & {
    write: (name: string, params: unknown) => void;
  };
  client.write = (name, params) => {
    wire.push({ name, params: params as Record<string, unknown> });
  };
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const position = {
    x: 1.5,
    y: -60,
    z: 2.5,
    offset(dx: number, dy: number, dz: number) {
      return { x: this.x + dx, y: this.y + dy, z: this.z + dz };
    },
  };
  Object.assign(bot, {
    _client: client,
    entity: { position, yaw: 0, pitch: 0 },
    swingArm: (hand: string) => client.write("arm_animation", { hand }),
    activateItem: () => client.write("use_item", { hand: 0 }),
    // like mineflayer with `force`: only the local rotation changes, nothing is written
    lookAt: () => {
      const entity = bot["entity"] as { yaw: number; pitch: number };
      entity.yaw = 0;
      entity.pitch = -Math.PI / 4;
      return Promise.resolve();
    },
    look: (yaw: number, pitch: number) => {
      const entity = bot["entity"] as { yaw: number; pitch: number };
      entity.yaw = yaw;
      entity.pitch = pitch;
      return Promise.resolve();
    },
  });
  return { bot: bot as unknown as Bot, wire, client };
}

describe("TestBot player actions", () => {
  it("sends the click packets of a right click on a face, and swings", () => {
    const { bot, wire } = fakeMineflayer();
    const testBot = TestBot.attach("Alice", bot);
    testBot.rightClickBlock(3, -61, 4, { face: "north" });
    assert.deepEqual(
      wire.map((packet) => packet.name),
      ["block_place", "arm_animation"],
    );
    assert.equal(wire[0]?.params["direction"], 2);
    testBot.rightClickBlock(0, 0, 0);
    assert.notEqual(wire[2]?.params["sequence"], wire[0]?.params["sequence"]);
  });

  it("sends the break packet of a left click, without waiting", () => {
    const { bot, wire } = fakeMineflayer();
    TestBot.attach("Alice", bot).leftClickBlock(1, 2, 3);
    assert.deepEqual(
      wire.map((packet) => packet.name),
      ["block_dig"],
    );
  });

  it("uses the held item and swings the arm", () => {
    const { bot, wire } = fakeMineflayer();
    const testBot = TestBot.attach("Alice", bot);
    testBot.useHeldItem();
    testBot.swingArm();
    assert.deepEqual(
      wire.map((packet) => packet.name),
      ["use_item", "arm_animation"],
    );
  });

  it("tells the server where the bot looks, although other rotation packets are dropped", async () => {
    const { bot, wire, client } = fakeMineflayer();
    const testBot = TestBot.attach("Alice", bot);
    await testBot.lookAt(5, -60, 5);
    await testBot.lookUp();
    assert.deepEqual(
      wire.map((packet) => packet.name),
      ["look", "look"],
    );
    client.write("look", { from: "physics" });
    assert.equal(wire.length, 2);
  });

  it("counts only its own death, and forgets it on clear", () => {
    const { bot } = fakeMineflayer();
    const testBot = TestBot.attach("Alice", bot);
    assert.equal(testBot.died, false);
    testBot.messages.push({ at: 0, text: "Bob was slain", translate: "death.attack.mob" });
    testBot.packets.push({ at: 0, name: "death_combat_event", data: { playerId: 99 } });
    assert.equal(testBot.died, false);
    (bot as unknown as EventEmitter).emit("death");
    assert.equal(testBot.died, true);
    testBot.clear();
    assert.equal(testBot.died, false);
  });
});

describe("trackDeath", () => {
  it("sets on the death event", () => {
    const emitter = new EventEmitter();
    const state = trackDeath(emitter as unknown as Bot);
    emitter.emit("death");
    assert.equal(state.died, true);
  });
});
