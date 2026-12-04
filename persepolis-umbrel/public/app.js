const statusEl = document.querySelector("#status");
const detailEl = document.querySelector("#detail");
const list = document.querySelector("#miners");

function describe(status) {
  const pool = status.pool || {};
  const miners = status.miners || [];
  const active = miners.filter((miner) => miner.state === "included");
  const quiet = miners.filter((miner) => miner.state === "quiet");
  const last = status.lastPush;

  if (pool.ok == null && !last && !status.pushing) return { title: "Checking…", detail: "", tone: "" };
  if (pool.ok === false) return { title: "Not connected", detail: "Trying again in a minute.", tone: "bad" };
  if ((status.addressErrors || []).length && miners.length === 0) {
    return { title: "Not connected", detail: "Trying again in a minute.", tone: "bad" };
  }
  if (status.identityError || status.configError) return { title: "Needs a restart", detail: "", tone: "bad" };
  if (status.canister?.paused || last?.outcome === "error") {
    return { title: "Not sending", detail: "Trying again in a minute.", tone: "bad" };
  }
  if (active.length) return { title: "Connected", detail: "Sending every minute.", tone: "ok" };
  if (quiet.length) return { title: "Connected", detail: "Miners are quiet.", tone: "ok" };
  if (pool.ok) return { title: "Connected", detail: "Waiting for miners.", tone: "ok" };
  return { title: "Checking…", detail: "", tone: "" };
}

function render(status) {
  const view = describe(status);
  statusEl.textContent = view.title;
  statusEl.className = view.tone;
  detailEl.textContent = view.detail;
  list.replaceChildren();
  for (const block of status.blocks || []) {
    if (block.state !== "included" || !block.height) continue;
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = block.name || "Miner";
    const side = document.createElement("span");
    side.className = "side";
    side.textContent = `Block ${Number(block.height).toLocaleString()}`;
    row.append(name, side);
    list.append(row);
  }
  for (const miner of status.miners || []) {
    if (!miner.name || miner.name === "(no name)") continue;
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = miner.name;
    const side = document.createElement("span");
    side.className = "side";
    side.textContent = miner.state === "included" ? miner.hashrateLabel : "Quiet";
    row.append(name, side);
    list.append(row);
  }
}

async function refresh() {
  try {
    const response = await fetch("/api/status");
    if (!response.ok) return;
    render(await response.json());
  } catch {
    statusEl.textContent = "Not connected";
    statusEl.className = "bad";
    detailEl.textContent = "";
  }
}

refresh();
setInterval(refresh, 3000);
