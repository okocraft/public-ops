import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JoinRefused, plainText } from "./bot.ts";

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
