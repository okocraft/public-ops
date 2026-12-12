import { scenario } from "@okocraft/paper-e2e";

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
  },
});
