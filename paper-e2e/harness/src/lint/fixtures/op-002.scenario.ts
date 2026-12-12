import { scenario, sleep } from "@okocraft/paper-e2e";

export default scenario({
  id: "OP-009",
  title: "A fixture that breaks the rules",
  async run(env, t) {
    env.settle();
    await sleep(500);
    const errors = env.server.errors();
    try {
      await t.pause(500, "x");
    } catch {}
    await t.checkAbsent({
      key: "quiet",
      title: "x",
      control: "missing-control",
      window: { ms: 1000, reason: "r" },
      observe: () => ({ a: 1 }),
      expect: () => ({ "nothing": true }),
    });
    t.check({
      key: "op-009-reply",
      title: "x",
      observed: { a: JSON.stringify(errors) },
      expect: {},
      covers: ["ZZ-999"],
    });
  },
});
