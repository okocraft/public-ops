import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { vanilla } from "./vanilla.ts";

describe("vanilla", () => {
  it("names the vanilla command", () => {
    assert.equal(vanilla("tp A 1 2 3"), "minecraft:tp A 1 2 3");
  });

  it("names both the execute and the command when a dimension is given", () => {
    assert.equal(
      vanilla("tp A 1 2 3", "minecraft:the_nether"),
      "minecraft:execute in minecraft:the_nether run minecraft:tp A 1 2 3",
    );
  });
});
