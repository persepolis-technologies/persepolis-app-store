import assert from "node:assert/strict";
import test from "node:test";
import { canonicalAddress } from "../src/btcAddress.js";

const p2wpkh = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const p2wsh = "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3";
const p2tr = "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0";
const p2pkh = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const p2sh = "33FFrcn4Tv1qgGEuXPkkPdr44DuWp3RzPo";

test("accepts mainnet addresses and canonicalizes bech32", () => {
  assert.equal(canonicalAddress(p2wpkh), p2wpkh);
  assert.equal(canonicalAddress(p2wsh), p2wsh);
  assert.equal(canonicalAddress(p2tr), p2tr);
  assert.equal(canonicalAddress(p2pkh), p2pkh);
  assert.equal(canonicalAddress(p2sh), p2sh);
  assert.equal(canonicalAddress(p2wpkh.toUpperCase()), p2wpkh);
  assert.equal(canonicalAddress(p2tr.toUpperCase()), p2tr);
});

test("rejects mixed case, testnet, bad checksums, and base58 case changes", () => {
  assert.equal(canonicalAddress("Bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"), null);
  assert.equal(canonicalAddress("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"), null);
  assert.equal(canonicalAddress("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5"), null);
  assert.equal(canonicalAddress(p2pkh.toLowerCase()), null);
  assert.equal(canonicalAddress("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"), null);
  assert.equal(canonicalAddress(""), null);
  assert.equal(canonicalAddress("not an address"), null);
});
