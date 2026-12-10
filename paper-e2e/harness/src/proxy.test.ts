import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { velocityConfig } from "./proxy.ts";

describe("velocityConfig", () => {
  const config = velocityConfig(25575, [
    { name: "hub", port: 25576 },
    { name: "game", port: 25577 },
  ]);

  it("binds to loopback only and is offline without forwarding", () => {
    assert.match(config, /bind = "127\.0\.0\.1:25575"/);
    assert.match(config, /online-mode = false/);
    assert.match(config, /player-info-forwarding-mode = "none"/);
  });

  it("registers the backends and joins the first one", () => {
    assert.match(config, /hub = "127\.0\.0\.1:25576"/);
    assert.match(config, /game = "127\.0\.0\.1:25577"/);
    assert.match(config, /try = \["hub"\]/);
  });

  it("does not rate-limit logins from the loopback address", () => {
    assert.match(config, /\[advanced\]\nlogin-ratelimit = 0/);
  });
});
