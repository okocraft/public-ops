import { scenario } from "../src/scenario.ts";

const VICTIM = "C";

/** The player-visible death messages the bot received: translation keys start with `death.`. */
function deathMessages(texts: readonly { translate: string | undefined }[]): number {
  return texts.filter((message) => message.translate?.startsWith("death.") === true).length;
}

/**
 * Plugin-agnostic example (a TESTING.md `OP-xxx` is mapped 1:1 to a file like this): a death is
 * announced exactly once to every player, and the victim receives the death screen data.
 */
export default scenario({
  id: "OP-EXAMPLE-001",
  title: "Death message is broadcast once to every player",
  bots: ["A", "B", "C"],
  async run(env, t) {
    await t.step("The server kills the victim", async () => {
      await env.act(() => env.server.command(`kill ${VICTIM}`), {
        until: () => deathMessages(env.bot("A").messages) > 0,
      });
      const counts = Object.fromEntries(
        ["A", "B", "C"].map((name) => [name, deathMessages(env.bot(name).messages)]),
      );
      t.check({
        key: "announced-once",
        title: "Every player receives the death message exactly once",
        observed: { deathMessages: counts },
        expect: {
          "A receives it once": counts["A"] === 1,
          "B receives it once": counts["B"] === 1,
          "the victim receives it once": counts[VICTIM] === 1,
        },
      });
      const screen = env.bot(VICTIM).received().packets("death_combat_event");
      t.check({
        key: "death-screen",
        title: "The victim receives death screen data from the server",
        observed: { deathScreenPackets: screen },
        expect: { "one packet": screen === 1 },
      });
    });
  },
});
