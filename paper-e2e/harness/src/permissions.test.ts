import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LUCKPERMS_REPLY, permissionCommand } from "./permissions.ts";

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
