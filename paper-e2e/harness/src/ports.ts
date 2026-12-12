import { createServer, type Server } from "node:net";

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address !== null && typeof address === "object") {
        resolve(address.port);
      } else {
        reject(new Error("the operating system gave no port"));
      }
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Ports that nothing listens on right now, all different. Several runs on one machine (other
 * repositories, other worktrees) then never fight over a port. The ports are free when this returns,
 * so start the servers right away.
 */
export async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    // Hold every socket until all are chosen, so the same port is never given twice.
    return await Promise.all(servers.map(listen));
  } finally {
    await Promise.all(servers.map((server) => (server.listening ? close(server) : undefined)));
  }
}
