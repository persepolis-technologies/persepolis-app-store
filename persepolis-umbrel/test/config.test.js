import assert from "node:assert/strict";
import test from "node:test";
import { ConfigError, defaultConfig, normalizeConfig } from "../src/config.js";

const principal = "aaaaa-aa";

test("keeps an empty controller list when an older settings file has none", () => {
  const config = normalizeConfig({
    poolApiUrl: "http://pool.test/api",
    intervalSeconds: 60,
    enabled: true,
    canisterId: "ruzk3-viaaa-aaaae-qku6a-cai",
    icHost: "https://icp-api.io",
  }, defaultConfig());
  assert.deepEqual(config.controllers, []);
});

test("accepts unique principals and rejects anonymous or duplicate values", () => {
  const config = normalizeConfig({ controllers: [principal] }, defaultConfig());
  assert.deepEqual(config.controllers, [principal]);

  assert.throws(
    () => normalizeConfig({ controllers: ["2vxsx-fae"] }, defaultConfig()),
    ConfigError,
  );
  assert.throws(
    () => normalizeConfig({ controllers: [principal, principal] }, defaultConfig()),
    ConfigError,
  );
  assert.throws(
    () => normalizeConfig({ controllers: ["not-a-principal"] }, defaultConfig()),
    ConfigError,
  );
});
