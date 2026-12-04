import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";

const ANONYMOUS = "2vxsx-fae";

export function identityFromSeed(seed) {
  const material = createHash("sha256").update(`persepolis-umbrel/v1/${seed}`).digest();
  return Ed25519KeyIdentity.generate(material);
}

async function writeIdentity(path, identity) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(identity.toJSON())}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

export async function loadIdentity(dataDir, env = {}) {
  const path = join(dataDir, "identity.json");
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    const identity = Ed25519KeyIdentity.fromParsedJson(parsed);
    const principal = identity.getPrincipal().toText();
    if (principal === ANONYMOUS) {
      return { identity: null, principal: null, error: "The saved identity is anonymous. It was left in place and will not be replaced." };
    }
    return { identity, principal, error: null };
  } catch (error) {
    if (error?.code !== "ENOENT") {
      return {
        identity: null,
        principal: null,
        error: "The saved identity could not be read. It was left in place so a new principal is not created by mistake.",
      };
    }
  }

  const seed = typeof env.APP_SEED === "string" ? env.APP_SEED.trim() : "";
  const identity = seed ? identityFromSeed(seed) : Ed25519KeyIdentity.generate();
  const principal = identity.getPrincipal().toText();
  if (principal === ANONYMOUS) {
    return { identity: null, principal: null, error: "The new identity was anonymous, so it was not saved." };
  }
  await writeIdentity(path, identity);
  return { identity, principal, error: null };
}
