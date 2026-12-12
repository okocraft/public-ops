import { scenario } from "@okocraft/paper-e2e";

/** The reply arrives within a second. */
const QUIET_WINDOW_MS = 1_000;

export default scenario({
  id: "OP-001",
  title: "A fixture that follows every rule",
  bots: ["Alice"],
  async run(env, t) {
    await env.act(() => env.bot("Alice").chat("/hello"));
    t.check({
      key: "reply",
      title: "The player is told hello",
      observed: { messages: env.bot("Alice").received() },
      expect: { "one message": env.bot("Alice").messages.length === 1 },
      covers: ["CB-001"],
    });
    await t.checkAbsent({
      key: "silence",
      title: "Nothing else arrives",
      control: "reply",
      window: { ms: QUIET_WINDOW_MS, reason: "the reply arrives within a second" },
      observe: () => ({ messages: env.bot("Alice").received() }),
      expect: (o) => ({ "no further message": o.messages.messages.length === 1 }),
    });
  },
});
