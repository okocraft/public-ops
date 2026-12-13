import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PAPER_SENTINEL,
  REJECTED_COMMAND,
  runSetupCommands,
  SetupCommandRejected,
  type OrderedConsole,
} from "./setup-commands.ts";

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

/** An ordered console whose answers appear in the log some time after the command, in order. */
function slowConsole(answers: Record<string, string[]>, delayMs: number) {
  const lines: string[] = [];
  const sent: string[] = [];
  const console: OrderedConsole & { run: () => Promise<string[]> } = {
    run: () => Promise.reject(new Error("the sentinel path does not use run")),
    mark: () => lines.length,
    command: (command) => {
      sent.push(command);
      setTimeout(
        () =>
          lines.push(
            ...(command.startsWith("minecraft:say ")
              ? [`[Server] ${command.slice("minecraft:say ".length)}`]
              : (answers[command] ?? [])),
          ),
        delayMs,
      );
    },
    waitForLog: async (pattern, timeoutMs, from) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = lines.slice(from).find((line) => pattern.test(line));
        if (found !== undefined) {
          return found;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error("timeout");
    },
    since: (mark) => lines.slice(mark),
  };
  return { console, sent };
}

describe("runSetupCommands with a sentinel", () => {
  it("reads a slow answer completely, and attributes it to its own command", async () => {
    const { console, sent } = slowConsole(
      { "bad one": ["Unknown or incomplete command", "bad one<--[HERE]"] },
      20,
    );
    await assert.rejects(
      runSetupCommands(console, ["good one", "bad one"], PAPER_SENTINEL),
      (error: unknown) => error instanceof SetupCommandRejected && error.command === "bad one",
    );
    assert.deepEqual(
      sent.filter((command) => !command.startsWith("minecraft:say ")),
      ["good one", "bad one"],
    );
  });

  it("does not blame a command for the answer of the one before it", async () => {
    const { console } = slowConsole({ first: ["Unknown or incomplete command"] }, 5);
    await assert.rejects(
      runSetupCommands(console, ["first", "second"], PAPER_SENTINEL),
      (error: unknown) => error instanceof SetupCommandRejected && error.command === "first",
    );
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
