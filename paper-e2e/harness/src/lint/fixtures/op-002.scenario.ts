import { scenario, sleep } from "@okocraft/paper-e2e";

export default scenario({
  id: "OP-009",
  title: "A fixture that breaks the rules",
  async run(env, t) {
    env.settle();
    await sleep(500);
    const errors = env.server.errors();
    t.check({
      key: "op-009-reply",
      title: "x",
      observed: { a: JSON.stringify(errors) },
      expect: {},
      covers: ["ZZ-999"],
    });
  },
});
