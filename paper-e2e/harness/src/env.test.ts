import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TestBot } from "./bot.ts";
import { blockCentre, E2eEnv } from "./env.ts";

/** An environment whose server is a script: every console command is recorded and answered from `answers`. */
function scripted(answers: (command: string) => string[] = () => []) {
  const timeouts: number[] = [];
  const env = new E2eEnv({ server: { dir: "/nonexistent" }, clientVersion: "1.21" });
  const sent: string[] = [];
  // Like the real one: returns when a line matches the pattern, else after the timeout with what came.
  env.server.runUntil = async (command: string, pattern: RegExp, timeoutMs = 3000) => {
    sent.push(command);
    timeouts.push(timeoutMs);
    const lines = answers(command);
    if (!lines.some((line) => pattern.test(line))) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(timeoutMs, 300)));
    }
    return lines;
  };
  env.server.command = (command: string): void => {
    sent.push(command);
  };
  return { env, sent, timeouts };
}

/** A bot whose inventory is a map of item name to count, changed by `receive`. */
function inventoryBot() {
  const items = new Map<string, number>();
  const held: string[] = [];
  const bot = {
    inventoryCount: (item: string) => items.get(item.replace(/^minecraft:/, "")) ?? 0,
    hold: (item: string) => {
      held.push(item);
      return Promise.resolve();
    },
  } as unknown as TestBot;
  return { bot, held, receive: (item: string, count: number) => items.set(item, count) };
}

describe("env.give", () => {
  it("waits until the item is in the inventory", async () => {
    const { bot, receive } = inventoryBot();
    const { env, sent } = scripted((command) => {
      if (command.startsWith("minecraft:give")) {
        setTimeout(() => receive("stone", 5), 50);
        return ["Gave 5 [Stone] to A"];
      }
      return [];
    });
    env.bots["A"] = bot;
    await env.give("A", "stone", 5);
    assert.deepEqual(sent, ["minecraft:give A minecraft:stone 5"]);
  });

  it("fails with the server's answer when the item is refused", async () => {
    const { bot } = inventoryBot();
    const { env } = scripted(() => ["Unknown item 'nothing'<--[HERE]"]);
    env.bots["A"] = bot;
    await assert.rejects(env.give("A", "nothing"), /refused to give.*Unknown item/);
  });

  it("empties the inventory first with replace, and hold equips the item", async () => {
    const { bot, held, receive } = inventoryBot();
    receive("dirt", 3);
    const { env, sent } = scripted((command) => {
      if (command.startsWith("minecraft:clear")) {
        receive("dirt", 0);
        return ["Removed 3 items from player A"];
      }
      if (command.startsWith("minecraft:give")) {
        receive("lily_pad", 2);
        return ["Gave 2 [Lily Pad] to A"];
      }
      return [];
    });
    env.bots["A"] = bot;
    await env.hold("A", "lily_pad", 2);
    assert.deepEqual(sent, ["minecraft:clear A", "minecraft:give A minecraft:lily_pad 2"]);
    assert.deepEqual(held, ["lily_pad"]);
  });
});

describe("world and teleport helpers", () => {
  it("sets the world border centre as x.0 z.0, in another dimension too", async () => {
    const { env, sent } = scripted(() => ["Set the center of the world border to 4.0, 6.0"]);
    await env.setWorldBorder({ center: [4, 6], size: 100, world: "minecraft:the_nether" });
    assert.deepEqual(sent, [
      "minecraft:execute in minecraft:the_nether run minecraft:worldborder center 4.0 6.0",
      "minecraft:execute in minecraft:the_nether run minecraft:worldborder set 100",
    ]);
  });

  it("fails when the border command is not answered", async () => {
    const { env } = scripted(() => ["Unknown or incomplete command"]);
    await assert.rejects(env.setWorldBorder({ size: 10 }), /was not accepted/);
  });

  it("reads the width of the border", async () => {
    const { env } = scripted(() => ["The world border is currently 59999968 blocks wide"]);
    assert.equal(await env.worldBorderSize(), 59999968);
  });

  it("force-loads an area and fails when the server does not accept it", async () => {
    // The answers of Paper 26.3: with a count for an area, and without one for a single chunk.
    const ok = scripted(() => [
      "Marked 4 chunks in minecraft:overworld from [0, 0] to [1, 1] to be force loaded",
    ]);
    await ok.env.forceload([0, 0], [64, 64], { world: "minecraft:overworld" });
    assert.deepEqual(ok.sent, [
      "minecraft:execute in minecraft:overworld run minecraft:forceload add 0 0 64 64",
    ]);
    const single = scripted(() => [
      "Marked chunk [0, 0] in minecraft:overworld to be force loaded",
    ]);
    await single.env.forceload([0, 0], [0, 0]);
    const repeat = scripted(() => ["No chunks were marked for force loading"]);
    await repeat.env.forceload([0, 0], [64, 64]);
    const bad = scripted(() => ["The specified area is too large (maximum 256, specified 1000)"]);
    await assert.rejects(bad.env.forceload([0, 0], [1, 1]), /was not accepted/);
  });

  it("waits longer than the console's usual window for a force-load on a busy runner", async () => {
    const { env, timeouts } = scripted(() => [
      "Marked 4 chunks in minecraft:overworld from [0, 0] to [1, 1] to be force loaded",
    ]);
    await env.forceload([0, 0], [64, 64]);
    assert.ok((timeouts[0] ?? 0) >= 30_000, `timeout was ${timeouts[0]} ms`);
  });

  it("keeps a bot alive with absorption and in spectator mode", () => {
    const { env, sent } = scripted();
    env.spectate("A", "B");
    env.absorb("A");
    assert.deepEqual(sent, [
      "minecraft:gamemode spectator A",
      "minecraft:gamemode spectator B",
      "minecraft:effect give A minecraft:absorption 1000 255 true",
    ]);
  });

  it("finds the teleports of one player in the log", () => {
    const { env } = scripted();
    env.server.lines.push(
      "[12:00:00 INFO]: Teleported A to 1.50, -60.00, 2.50",
      "[12:00:01 INFO]: Teleported B to 0.50, -60.00, 0.50",
    );
    assert.deepEqual(env.teleportAnswers("A"), [
      "[12:00:00 INFO]: Teleported A to 1.50, -60.00, 2.50",
    ]);
  });

  it("gives block-centred coordinates", () => {
    assert.deepEqual(blockCentre(8, -60, -3), { x: 8.5, y: -60, z: -2.5 });
  });
});

describe("env.listen and env.events", () => {
  it("reads the logged events after a log position", async () => {
    const { env } = scripted();
    env.helper = () =>
      Promise.resolve([{ tag: "LISTENING", fields: { event: "PortalCreateEvent" } }]);
    await env.listen("org.bukkit.event.world.PortalCreateEvent");
    env.server.lines.push(
      "[12:00:00 INFO]: [E2EHelper] E2E EVENT name=PortalCreateEvent cancelled=false world=minecraft:overworld reason=FIRE",
    );
    const mark = env.server.mark();
    env.server.lines.push(
      "[12:00:01 INFO]: [E2EHelper] E2E EVENT name=PortalCreateEvent cancelled=true world=minecraft:the_nether reason=NETHER_PAIR",
    );
    assert.equal(env.events().length, 2);
    assert.deepEqual(
      env
        .events(mark, "PortalCreateEvent")
        .map((event) => [event.cancelled, event.world, event.reason]),
      [[true, "minecraft:the_nether", "NETHER_PAIR"]],
    );
  });

  it("fails when the helper does not confirm the listener", async () => {
    const { env } = scripted();
    env.helper = () => Promise.resolve([{ tag: "ERROR", fields: { message: "not_an_event" } }]);
    await assert.rejects(env.listen("java.lang.String"), /did not start listening/);
  });
});

describe("vanilla commands under a plugin that replaces them", () => {
  it("names the vanilla command for teleports, blocks and the dimension", async () => {
    const { env, sent } = scripted((command) =>
      command.includes("setblock") ? ["Changed the block"] : ["Teleported A"],
    );
    await env.teleport("A", 1, -60, 2);
    await env.teleport("A", 3, 70, 4, { world: "minecraft:the_nether" });
    await env.setBlock(0, 0, 0, "stone", { world: "minecraft:the_end" });
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- `fill` is the console command, not Array#fill
    await env.fill([0, 0, 0], [1, 1, 1], "air");
    assert.deepEqual(sent, [
      "minecraft:tp A 1 -60 2",
      "minecraft:execute in minecraft:the_nether run minecraft:tp A 3 70 4",
      "minecraft:execute in minecraft:the_end run minecraft:setblock 0 0 0 stone replace",
      "minecraft:fill 0 0 0 1 1 1 air replace",
    ]);
  });
});

describe("env.matches", () => {
  it("returns the count of a passed test and 0 for a failed one", async () => {
    const passed = scripted(() => ["[12:00:00 INFO]: Test passed, count: 3"]);
    assert.equal(await passed.env.matches("execute if entity @e"), 3);
    const single = scripted(() => ["[12:00:00 INFO]: Test passed"]);
    assert.equal(await single.env.matches("execute if block 0 0 0 stone"), 1);
    const failed = scripted(() => ["[12:00:00 INFO]: Test failed"]);
    assert.equal(await failed.env.matches("execute in minecraft:the_end if entity @e"), 0);
  });

  it("throws when the server says nothing, with the reason `execute at` is unreliable", async () => {
    const { env } = scripted(() => []);
    await assert.rejects(env.matches("execute at A if entity @e"), /prints nothing when it fails/);
  });

  it("waits for a player at a point by coordinates, in the dimension", async () => {
    let calls = 0;
    const { env, sent } = scripted(() => (++calls < 3 ? ["Test failed"] : ["Test passed"]));
    const reached = await env.waitForPlayerAt(
      "A",
      { x: 0, y: -60, z: 0 },
      { world: "minecraft:the_nether", timeoutMs: 3000 },
    );
    assert.equal(reached, true);
    assert.equal(
      sent[0],
      "minecraft:execute in minecraft:the_nether if entity @a[name=A,x=0,y=-60,z=0,distance=..4]",
    );
  });

  it("treats a block test on an unloaded chunk as not (yet) matching", async () => {
    const { env } = scripted(() => ["That position is not loaded"]);
    const started = Date.now();
    assert.equal(await env.matches("execute if block 99999 0 0 stone", 5000), 0);
    assert.ok(Date.now() - started < 200, "returned at the answer, not after the timeout");
    assert.equal(
      await env.waitForBlock({ x: 99999, y: 0, z: 0 }, "stone", { timeoutMs: 100 }),
      false,
    );
  });

  it("reports a block that never appears", async () => {
    const { env } = scripted(() => ["Test failed"]);
    assert.equal(
      await env.waitForBlock({ x: 0, y: 0, z: 0 }, "minecraft:water", { timeoutMs: 100 }),
      false,
    );
  });
});
