import { afterEach, beforeEach } from "vitest";
import { _clearCacheForTests } from "../src/cache/index.js";
import { _resetEnvForTests } from "../src/env.js";
import { _resetAuthLimitForTests, _resetRateLimitForTests } from "../src/middleware/core.js";
import { _resetBreakerForTests } from "../src/saavn/client.js";
import { _resetEgressForTests } from "../src/saavn/egress.js";

beforeEach(() => {
  _clearCacheForTests();
  _resetEgressForTests();
  _resetBreakerForTests();
  _resetEnvForTests();
  _resetRateLimitForTests();
  _resetAuthLimitForTests();
});
afterEach(() => {
  delete process.env.EGRESS_IP_OVERRIDE;
});
