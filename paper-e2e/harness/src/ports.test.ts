import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";
import { freePorts, portsFor } from "./ports.ts";

function listenOn(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });
}

describe("freePorts", () => {
  it("gives different ports that can be listened on", async () => {
    const ports = await freePorts(5);
    assert.equal(new Set(ports).size, 5);
    for (const port of ports) {
      await listenOn(port);
    }
  });

  it("never gives the same port twice in a process", async () => {
    const all = [...(await freePorts(50)), ...(await freePorts(50))];
    assert.equal(new Set(all).size, 100);
  });
});

describe("portsFor", () => {
  it("counts up from the base port when there is one", async () => {
    assert.deepEqual(await portsFor(30000, 2), { main: 30000, others: [30001, 30002] });
  });

  it("gives distinct free ports without a base port", async () => {
    const { main, others } = await portsFor(undefined, 2);
    assert.equal(new Set([main, ...others]).size, 3);
    await listenOn(main);
  });
});
