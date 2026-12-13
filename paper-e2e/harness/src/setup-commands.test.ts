import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REJECTED_COMMAND, runSetupCommands, SetupCommandRejected } from "./setup-commands.ts";

function consoleAnswering(answers: Record<string, string[]>) {
  const sent: string[] = [];
  return {
    sent,
    run: (command: string): Promise<string[]> => {
      sent.push(command);
      return Promise.resolve(answers[command] ?? []);
    },
  };
}

describe("runSetupCommands", () => {
  it("accepts commands that answer or stay silent", async () => {
    const console = consoleAnswering({
      "time set midnight": ["[12:00:00 INFO]: Set the time to 18000"],
    });
    await runSetupCommands(console, ["difficulty hard", "time set midnight"]);
    assert.deepEqual(console.sent, ["difficulty hard", "time set midnight"]);
  });

  it("throws with the command and the answer when the server rejects it", async () => {
    const console = consoleAnswering({
      "gamerule announce_advancements false": [
        "[12:00:00 ERROR]: Unknown or incomplete command, see below for error",
        "[12:00:00 ERROR]: gamerule announce_advancements<--[HERE]",
      ],
    });
    await assert.rejects(
      runSetupCommands(console, ["gamerule announce_advancements false", "never sent"]),
      (error: unknown) =>
        error instanceof SetupCommandRejected &&
        error.command === "gamerule announce_advancements false" &&
        error.answer.length === 2 &&
        /announce_advancements<--\[HERE\]/.test(error.message),
    );
    assert.deepEqual(console.sent, ["gamerule announce_advancements false"]);
  });
});

describe("REJECTED_COMMAND", () => {
  it("matches the usage errors of Paper and Velocity", () => {
    for (const line of [
      "Unknown or incomplete command, see below for error",
      "Incorrect argument for command",
      "Command not found",
      "gamerule foo<--[HERE]",
    ]) {
      assert.match(line, REJECTED_COMMAND);
    }
  });

  it("does not match ordinary answers", () => {
    for (const line of [
      "Set the time to 18000",
      "[LP] Set foo.bar to true for default.",
      "No entity was found",
    ]) {
      assert.doesNotMatch(line, REJECTED_COMMAND);
    }
  });
});
