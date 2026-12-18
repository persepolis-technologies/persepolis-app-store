import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Principal } from "@icp-sdk/core/principal";

export const DEFAULT_CANISTER_ID = "ruzk3-viaaa-aaaae-qku6a-cai";
export const DEFAULT_IC_HOST = "https://icp-api.io";
export const DEFAULT_POOL_API_URL = "http://public-pool_proxy_1/api";

export class ConfigError extends Error {}

export const MAX_CONTROLLERS = 8;

export function defaultConfig(env = {}) {
  return {
    poolApiUrl: clean(env.POOL_API_URL) || DEFAULT_POOL_API_URL,
    intervalSeconds: 60,
    enabled: true,
    canisterId: clean(env.CANISTER_ID) || DEFAULT_CANISTER_ID,
    icHost: clean(env.IC_HOST) || DEFAULT_IC_HOST,
    controllers: [],
  };
}

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function parseUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${label} is not a URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`${label} has to be an http or https URL.`);
  }
  if (url.username || url.password) {
    throw new ConfigError(`${label} cannot include a username or password.`);
  }
  return url;
}

function checkPoolUrl(value) {
  const url = parseUrl(value, "The Public Pool URL");
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/pool")) path = path.slice(0, -"/pool".length);
  if (path === "" || path === "/") path = "/api";
  return `${url.origin}${path}`;
}

function checkHost(value) {
  return parseUrl(value, "The Internet Computer host").origin;
}

export function normalizeControllers(input) {
  if (input == null) return [];
  if (!Array.isArray(input)) {
    throw new ConfigError("Paired User IDs have to be a list.");
  }
  if (input.length > MAX_CONTROLLERS) {
    throw new ConfigError(`You can pair at most ${MAX_CONTROLLERS} User IDs.`);
  }
  const controllers = [];
  const seen = new Set();
  for (const value of input) {
    const text = clean(value);
    let principal;
    try {
      principal = Principal.fromText(text);
    } catch {
      throw new ConfigError("That is not a User ID.");
    }
    if (principal.isAnonymous()) {
      throw new ConfigError("A paired User ID cannot be anonymous.");
    }
    const normalized = principal.toText();
    if (seen.has(normalized)) {
      throw new ConfigError("The same User ID is listed twice.");
    }
    seen.add(normalized);
    controllers.push(normalized);
  }
  return controllers;
}

export function normalizeConfig(input, base) {
  const source = input ?? {};
  const poolApiUrl = checkPoolUrl(clean(source.poolApiUrl ?? base.poolApiUrl));
  const intervalSeconds = Number(source.intervalSeconds ?? base.intervalSeconds);
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 30 || intervalSeconds > 3600) {
    throw new ConfigError("The push interval has to be a whole number of seconds from 30 to 3600.");
  }
  if (source.enabled != null && typeof source.enabled !== "boolean") {
    throw new ConfigError("Automatic pushing has to be on or off.");
  }
  const canisterId = clean(source.canisterId ?? base.canisterId);
  let principal;
  try {
    principal = Principal.fromText(canisterId);
  } catch {
    throw new ConfigError("The canister id is not a principal.");
  }
  if (principal.isAnonymous()) {
    throw new ConfigError("The canister id cannot be the anonymous principal.");
  }
  const icHost = checkHost(clean(source.icHost ?? base.icHost));
  const controllers = normalizeControllers(
    source.controllers === undefined ? base.controllers : source.controllers,
  );
  return {
    poolApiUrl,
    intervalSeconds,
    enabled: source.enabled ?? base.enabled,
    canisterId: principal.toText(),
    icHost,
    controllers,
  };
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

export async function loadConfig(dataDir, env = {}) {
  const path = join(dataDir, "config.json");
  const fallback = defaultConfig({});
  const defaults = defaultConfig(env);
  let source = defaults;
  let fileError = null;
  try {
    source = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      fileError = error instanceof SyntaxError
        ? "Settings file is not valid JSON. The file was left in place."
        : `Could not read settings. ${error.message}`;
      source = defaults;
    }
  }
  if (fileError) return { config: fallback, error: fileError };
  try {
    return { config: normalizeConfig(source, defaults), error: null };
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "Settings could not be read.";
    return { config: fallback, error: `${message} The file was left in place.` };
  }
}

export async function saveConfig(dataDir, config) {
  await writeJson(join(dataDir, "config.json"), config);
}
