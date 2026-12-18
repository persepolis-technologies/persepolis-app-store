import { connect } from "node:net";

const TIMEOUT_MS = 5_000;

function cgminerCommand(ip, command, parameter) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: ip, port: 4028 });
    const chunks = [];
    const timer = setTimeout(() => {
      finish(new Error("The cgminer API timed out."));
    }, TIMEOUT_MS);
    socket.on("connect", () => {
      socket.write(JSON.stringify(parameter ? { command, parameter } : { command }));
    });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) {
        reject(error);
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim();
      if (!text) {
        resolve({ STATUS: [{ STATUS: "S", Msg: "connection closed" }] });
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({ raw: text });
      }
    };
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.includes("\0")) finish();
      else {
        try {
          JSON.parse(text.replace(/\0/g, "").trim());
          finish();
        } catch {
          // Wait for the rest of the reply.
        }
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => finish());
  });
}

function cgminerFailed(reply) {
  const status = Array.isArray(reply?.STATUS) ? reply.STATUS[0] : null;
  const code = String(status?.STATUS ?? "").toUpperCase();
  const message = String(status?.Msg ?? reply?.raw ?? "");
  if (code === "E" || code === "F") return message || "The cgminer API rejected the restart.";
  if (/access denied|invalid command/i.test(message)) return message;
  return null;
}

export async function rebootDevice(device, { fetchImpl = fetch } = {}) {
  if (!device?.ip || !device?.kind) {
    return { ok: false, reason: "No local miner matched this worker." };
  }
  try {
    if (device.kind === "bitaxe") {
      const response = await fetchImpl(`http://${device.ip}/api/system/restart`, {
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 401) {
        return { ok: false, reason: "The miner requires an API password." };
      }
      if (!response.ok) {
        return { ok: false, reason: `The Bitaxe API returned HTTP ${response.status}.` };
      }
      return { ok: true };
    }
    if (device.kind === "cgminer") {
      const reply = await cgminerCommand(device.ip, "restart");
      const failed = cgminerFailed(reply);
      if (!failed) return { ok: true };
      // Avalon refuses restart and reboots with ascset instead.
      if (/access denied|invalid command/i.test(failed)) {
        const reboot = await cgminerCommand(device.ip, "ascset", "0,reboot,0");
        const rebootFailed = cgminerFailed(reboot);
        if (!rebootFailed) return { ok: true };
        if (/access denied/i.test(rebootFailed)) {
          return { ok: false, reason: "The cgminer API refused the restart. Privileged access is required." };
        }
        return { ok: false, reason: rebootFailed };
      }
      return { ok: false, reason: failed };
    }
    return { ok: false, reason: "This miner type cannot be rebooted yet." };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "The miner did not answer.",
    };
  }
}
