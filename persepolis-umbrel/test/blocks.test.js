import assert from "node:assert/strict";
import test from "node:test";
import { buildBlocks } from "../src/blocks.js";

const address = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

test("keeps a Public Pool block and drops a bad height without dropping the valid one", () => {
  const { blocks, rows } = buildBlocks({
    blocks: [
      { height: 900_000, btcAddress: address.toUpperCase(), name: "bitaxe", sessionId: "abcd1234" },
      { height: 0, btcAddress: address, name: "nano", sessionId: "bbbb2222" },
      { height: 900_000, btcAddress: address, name: "bitaxe", sessionId: "abcd1234" },
    ],
  });

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].btcAddress, address);
  assert.equal(blocks[0].name, "bitaxe");
  assert.equal(blocks[0].height, 900_000n);
  assert.deepEqual(blocks[0].sessionId, ["abcd1234"]);
  assert.equal(rows.filter((row) => row.state === "skipped").length, 1);
});

test("omits a session id the canister would reject", () => {
  const { blocks } = buildBlocks({
    blocks: [{ height: "900001", btcAddress: address, name: "bitaxe", sessionId: "has space" }],
  });
  assert.deepEqual(blocks[0].sessionId, []);
  assert.equal(blocks[0].height, 900_001n);
});
