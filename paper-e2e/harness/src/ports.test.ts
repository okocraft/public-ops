import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";
import { freePorts } from "./ports.ts";

describe("freePorts", () => {
  it("gives different ports that can be listened on", async () => {
    const ports = await freePorts(5);
    assert.equal(new Set(ports).size, 5);
    for (const port of ports) {
      await new Promise<void>((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
      });
    }
  });

  it("does not hand out a port that is in use", async () => {
    const [busy] = await freePorts(1);
    assert.notEqual(busy, undefined);
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(busy, "127.0.0.1", () => resolve()));
    try {
      const ports = await freePorts(20);
      assert.ok(!ports.includes(busy ?? -1));
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  });
});
