const statusEl = document.querySelector("#status");
const detailEl = document.querySelector("#detail");
const list = document.querySelector("#miners");
const form = document.querySelector("#pair-form");
const principalInput = document.querySelector("#principal");
const pairError = document.querySelector("#pair-error");
const controllersEl = document.querySelector("#controllers");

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

function matched(status, miner) {
  return (status.devices || []).some((device) => device.name === miner.name && device.btcAddress === miner.btcAddress && device.matched);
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
    const live = miner.state === "included" ? miner.hashrateLabel : "Quiet";
    side.textContent = (status.controllers || []).length
      ? `${live} · ${matched(status, miner) ? "Ready to reboot" : "Looking for device"}`
      : live;
    row.append(name, side);
    list.append(row);
  }

  controllersEl.replaceChildren();
  for (const principal of status.controllers || []) {
    const row = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = principal;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => void saveControllers((status.controllers || []).filter((item) => item !== principal)));
    row.append(text, remove);
    controllersEl.append(row);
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

async function saveControllers(controllers) {
  pairError.hidden = true;
  try {
    const response = await fetch("/api/controllers", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ controllers }),
    });
    const body = await response.json();
    if (!response.ok) {
      pairError.hidden = false;
      pairError.textContent = body.error || "Could not save that User ID.";
      return;
    }
    principalInput.value = "";
    render(body.status);
  } catch {
    pairError.hidden = false;
    pairError.textContent = "Could not save that User ID.";
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const principal = principalInput.value.trim();
  if (!principal) return;
  const current = [...controllersEl.querySelectorAll("li span")].map((item) => item.textContent);
  if (current.includes(principal)) {
    pairError.hidden = false;
    pairError.textContent = "That User ID is already paired.";
    return;
  }
  void saveControllers([...current, principal]);
});

refresh();
setInterval(refresh, 3000);
