import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { lanPrefixes, matchDevices } from "../src/discover.js";
import { rebootDevice } from "../src/reboot.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

test("matches a miner whose pool login is only the Bitcoin address", () => {
  const matches = matchDevices(
    [{ btcAddress: address, name: "cgminer", stratumNames: ["worker"], userAgent: "cgminer" }],
    [{ kind: "cgminer", ip: "192.168.1.21", stratumUser: address, hostname: "" }],
  );
  assert.deepEqual(matches[`${address}\ncgminer`], [{ kind: "cgminer", ip: "192.168.1.21" }]);
});

test("matches a cgminer whose pool name is the default worker", () => {
  const matches = matchDevices(
    [{ btcAddress: address, name: "cgminer", stratumNames: ["worker"], userAgent: "cgminer" }],
    [{ kind: "cgminer", ip: "192.168.1.21", stratumUser: `${address}.worker`, hostname: "" }],
  );
  assert.deepEqual(matches[`${address}\ncgminer`], [{ kind: "cgminer", ip: "192.168.1.21" }]);
});

test("groups every device that shares one stratum login", () => {
  const matches = matchDevices(
    [{ btcAddress: address, name: "cgminer", stratumNames: ["worker"], userAgent: "cgminer" }],
    [
      { kind: "cgminer", ip: "192.168.1.21", stratumUser: `${address}.worker`, hostname: "" },
      { kind: "cgminer", ip: "192.168.1.22", stratumUser: `${address}.worker`, hostname: "" },
      { kind: "cgminer", ip: "192.168.1.23", stratumUser: `${address}.other`, hostname: "" },
    ],
  );
  assert.deepEqual(matches[`${address}\ncgminer`], [
    { kind: "cgminer", ip: "192.168.1.21" },
    { kind: "cgminer", ip: "192.168.1.22" },
  ]);
});

test("matches every device on the same login and leaves a different name alone", () => {
  const workers = [
    { btcAddress: address, name: "bitaxe" },
    { btcAddress: address, name: "nano3s" },
  ];
  const matches = matchDevices(workers, [
    { kind: "bitaxe", ip: "192.168.1.20", stratumUser: `${address}.bitaxe`, hostname: "bitaxe" },
    { kind: "cgminer", ip: "192.168.1.21", stratumUser: `${address}.nano3s`, hostname: "" },
    { kind: "bitaxe", ip: "192.168.1.22", stratumUser: `${address}.bitaxe`, hostname: "other" },
  ]);
  assert.deepEqual(matches[`${address}\nbitaxe`], [
    { kind: "bitaxe", ip: "192.168.1.20" },
    { kind: "bitaxe", ip: "192.168.1.22" },
  ]);
  assert.deepEqual(matches[`${address}\nnano3s`], [{ kind: "cgminer", ip: "192.168.1.21" }]);
});

test("does not give an address-only login to a different worker name", () => {
  const matches = matchDevices(
    [
      { btcAddress: address, name: "cgminer", stratumNames: ["worker"], userAgent: "cgminer" },
      { btcAddress: address, name: "bitaxe", stratumNames: ["bitaxe"], userAgent: "bitaxe" },
    ],
    [{ kind: "cgminer", ip: "192.168.1.21", stratumUser: address, hostname: "" }],
  );
  assert.deepEqual(matches[`${address}\ncgminer`], [{ kind: "cgminer", ip: "192.168.1.21" }]);
  assert.equal(matches[`${address}\nbitaxe`], undefined);
});

test("does not match the same worker name on a different address", () => {
  const other = "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3";
  const matches = matchDevices(
    [{ btcAddress: address, name: "s21" }],
    [{ kind: "cgminer", ip: "192.168.1.30", stratumUser: `${other}.s21`, hostname: "" }],
  );
  assert.equal(matches[`${address}\ns21`], undefined);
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

test("reboots an Avalon with ascset when restart is refused", async () => {
  const commands = [];
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      const body = JSON.parse(chunk.toString());
      commands.push(body.parameter ? `${body.command}|${body.parameter}` : body.command);
      const denied = body.command === "restart";
      socket.end(JSON.stringify({
        STATUS: [{ STATUS: denied ? "E" : "S", Msg: denied ? "Access denied" : "ASC 0 set OK" }],
        id: body.command,
      }));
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
    assert.deepEqual(commands, ["restart", "ascset|0,reboot,0"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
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
