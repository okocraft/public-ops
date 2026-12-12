import { createServer, type Server } from "node:net";

/** Ports below the range the operating system hands to outgoing connections (32768 and up on Linux). */
const FIRST_PORT = 20_000;
const PORT_COUNT = 12_000;

/** Ports this process handed out; they are never given twice, even after the socket was released. */
const handedOut = new Set<number>();

function tryListen(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => resolve(true));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (server.listening) {
      server.close(() => resolve());
    } else {
      resolve();
    }
  });
}

/**
 * Ports that nothing listens on right now, all different. Several runs on one machine (other
 * repositories, other worktrees) then never fight over a port. A port is picked at random below the
 * range of outgoing connections, so a bot or a proxy connection is unlikely to take it before the
 * server binds it. The ports are free when this returns, so start the servers right away.
 */
export async function freePorts(count: number): Promise<number[]> {
  const holders: Server[] = [];
  const ports: number[] = [];
  try {
    // Hold every socket until all are chosen, so the same port is never given twice.
    for (let attempt = 0; ports.length < count; attempt++) {
      if (attempt > 1000) {
        throw new Error(`Found no free port for ${count} servers.`);
      }
      const port = FIRST_PORT + Math.floor(Math.random() * PORT_COUNT);
      if (handedOut.has(port)) {
        continue;
      }
      const holder = createServer();
      holders.push(holder);
      if (await tryListen(holder, port)) {
        ports.push(port);
      }
    }
    for (const port of ports) {
      handedOut.add(port);
    }
    return ports;
  } finally {
    await Promise.all(holders.map(close));
  }
}

/**
 * The ports of one scenario: the first one and `others` more. With a base port they are consecutive
 * (`base`, `base + 1`, ...); without it they are free ports.
 */
export async function portsFor(
  base: number | undefined,
  others: number,
): Promise<{ readonly main: number; readonly others: number[] }> {
  const ports =
    base === undefined
      ? await freePorts(1 + others)
      : Array.from({ length: 1 + others }, (_, k) => base + k);
  const [main, ...rest] = ports;
  if (main === undefined) {
    throw new Error("No port was assigned.");
  }
  return { main, others: rest };
}
