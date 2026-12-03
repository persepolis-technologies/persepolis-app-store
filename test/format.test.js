import assert from "node:assert/strict";
import test from "node:test";
import { explainNetworkError } from "../src/format.js";

test("unwraps the cause of a Node fetch failure", () => {
  const error = new Error("fetch failed");
  error.cause = Object.assign(new Error("connect ECONNREFUSED 192.0.2.1:2019"), { code: "ECONNREFUSED" });
  assert.match(explainNetworkError(error, "Public Pool"), /Could not reach Public Pool/);
  assert.doesNotMatch(explainNetworkError(error, "Public Pool"), /fetch failed/);
});
