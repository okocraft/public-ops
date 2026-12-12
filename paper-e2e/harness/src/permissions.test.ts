import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LUCKPERMS_REPLY, permissionCommand, runLuckPerms } from "./permissions.ts";

describe("permissionCommand", () => {
  it("sets a node of a user on Paper", () => {
    assert.equal(
      permissionCommand("lp", "user Alice", "hugs.command", "true"),
      "lp user Alice permission set hugs.command true",
    );
  });

  it("denies a node and removes it again", () => {
    assert.equal(
      permissionCommand("lp", "user Alice", "a.b", "false"),
      "lp user Alice permission set a.b false",
    );
    assert.equal(
      permissionCommand("lp", "user Alice", "a.b", "unset"),
      "lp user Alice permission unset a.b",
    );
  });

  it("addresses the default group on Velocity", () => {
    assert.equal(
      permissionCommand("lpv", "group default", "a.b", "true"),
      "lpv group default permission set a.b true",
    );
  });

  it("recognises the answer of LuckPerms", () => {
    assert.match("[LP] Set a.b to true for Alice in context global.", LUCKPERMS_REPLY);
  });
});

const answering = (lines: string[]) => ({
  runUntil: async () => lines,
});

describe("runLuckPerms", () => {
  it("returns the lines of the answer", async () => {
    const lines = ["[LP] Set a.b to true for Alice in context global."];
    assert.deepEqual(
      await runLuckPerms(answering(lines), "lp user Alice permission set a.b true"),
      lines,
    );
  });

  it("says the dependency is missing when nothing answers", async () => {
    await assert.rejects(
      runLuckPerms(answering(["Unknown or incomplete command, see below for error"]), "lp x"),
      /"luckperms" in the "dependencies"/,
    );
  });

  it("refuses an answer that the player was not found", async () => {
    await assert.rejects(
      runLuckPerms(answering(["[LP] A user for Alice could not be found."]), "lp x"),
      /refused.*could not be found/,
    );
  });

  it("accepts the answer of an unset that had nothing to remove", async () => {
    const lines = ["[LP] Alice does not have a.b set in context global."];
    assert.deepEqual(await runLuckPerms(answering(lines), "lp x"), lines);
  });
});
