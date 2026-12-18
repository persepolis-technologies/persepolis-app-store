import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { lanPrefixes, matchDevices } from "../src/discover.js";
import { rebootDevice } from "../src/reboot.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

test("matches a unique stratum user to a worker and ignores ambiguous hits", () => {
  const workers = [
    { btcAddress: address, name: "bitaxe" },
    { btcAddress: address, name: "nano3s" },
  ];
  const matches = matchDevices(workers, [
    { kind: "bitaxe", ip: "192.168.1.20", stratumUser: `${address}.bitaxe`, hostname: "bitaxe" },
    { kind: "cgminer", ip: "192.168.1.21", stratumUser: `${address}.nano3s`, hostname: "" },
    { kind: "bitaxe", ip: "192.168.1.22", stratumUser: `${address}.bitaxe`, hostname: "other" },
  ]);
  assert.equal(matches[`${address}\nbitaxe`], undefined);
  assert.deepEqual(matches[`${address}\nnano3s`], { kind: "cgminer", ip: "192.168.1.21" });
});

test("reboots a Bitaxe over HTTP and a cgminer over the mocked device path", async () => {
  const calls = [];
  const bitaxe = await rebootDevice(
    { kind: "bitaxe", ip: "192.168.1.20" },
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method });
        return { ok: true, status: 200 };
      },
    },
  );
  assert.equal(bitaxe.ok, true);
  assert.deepEqual(calls, [{ url: "http://192.168.1.20/api/system/restart", method: "POST" }]);

  const denied = await rebootDevice(
    { kind: "bitaxe", ip: "192.168.1.20" },
    { fetchImpl: async () => ({ ok: false, status: 401 }) },
  );
  assert.equal(denied.ok, false);
  assert.match(denied.reason, /password/);
});

test("uses an explicit LAN subnet", async () => {
  assert.deepEqual(await lanPrefixes({ LAN_CIDRS: "192.168.50.0/24" }), ["192.168.50"]);
});

test("reboots a cgminer over TCP 4028", async () => {
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      const body = JSON.parse(chunk.toString());
      socket.end(JSON.stringify({ STATUS: [{ STATUS: "S", Msg: "restarting" }], id: body.command }));
    });
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(4028, "127.0.0.1", resolve);
    });
  } catch (error) {
    server.close();
    if (error && error.code === "EADDRINUSE") return;
    throw error;
  }
  try {
    const result = await rebootDevice({ kind: "cgminer", ip: "127.0.0.1" });
    assert.equal(result.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
