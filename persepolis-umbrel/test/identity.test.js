import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { identityFromSeed, loadIdentity } from "../src/identity.js";

test("the same Umbrel seed always makes the same principal", () => {
  const first = identityFromSeed("umbrel-seed").getPrincipal().toText();
  const second = identityFromSeed("umbrel-seed").getPrincipal().toText();
  assert.equal(first, second);
  assert.notEqual(first, identityFromSeed("other-seed").getPrincipal().toText());
  assert.notEqual(first, "2vxsx-fae");
});

test("a saved identity is reused and a broken file is not replaced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "persepolis-identity-"));
  try {
    const first = await loadIdentity(dir, { APP_SEED: "same-seed" });
    const second = await loadIdentity(dir, { APP_SEED: "different-seed" });
    assert.equal(first.principal, second.principal);
    assert.equal(first.error, null);

    const path = join(dir, "identity.json");
    const original = await readFile(path, "utf8");
    await writeFile(path, "{not json");
    const broken = await loadIdentity(dir, { APP_SEED: "same-seed" });
    assert.equal(broken.identity, null);
    assert.match(broken.error, /left in place/);
    assert.equal(await readFile(path, "utf8"), "{not json");
    await writeFile(path, original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
