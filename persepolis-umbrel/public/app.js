const statusEl = document.querySelector("#status");
const detailEl = document.querySelector("#detail");
const list = document.querySelector("#miners");
const form = document.querySelector("#pair-form");
const principalInput = document.querySelector("#principal");
const addButton = form.querySelector("button");
const pairError = document.querySelector("#pair-error");
const controllersEl = document.querySelector("#controllers");

let busy = false;
let latest = null;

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

function spinner() {
  const mark = document.createElement("span");
  mark.className = "spinner";
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

const plusIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>';
const trashIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16" /><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /><path d="M7 7l1 13h8l1-13" /><path d="M10 11v6M14 11v6" /></svg>';

function setBusy(button, on) {
  button.disabled = on;
  button.classList.toggle("busy", on);
  button.replaceChildren();
  if (on) button.append(spinner());
  else button.innerHTML = button.dataset.icon;
}

function render(status) {
  latest = status;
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
    const many = Number(miner.deviceCount) > 1 ? `${miner.deviceCount} miners · ` : "";
    side.textContent = (status.controllers || []).length
      ? `${many}${live} · ${matched(status, miner) ? "Ready to reboot" : "Looking for device"}`
      : `${many}${live}`;
    row.append(name, side);
    list.append(row);
  }

  if (busy) return;
  controllersEl.replaceChildren();
  for (const principal of status.controllers || []) {
    const row = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = principal;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.icon = trashIcon;
    remove.setAttribute("aria-label", "Delete User ID");
    remove.innerHTML = trashIcon;
    remove.addEventListener("click", () => void saveControllers(
      (status.controllers || []).filter((item) => item !== principal),
      remove,
    ));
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

function showError(message) {
  pairError.hidden = false;
  pairError.textContent = message;
}

async function saveControllers(controllers, button) {
  pairError.hidden = true;
  busy = true;
  principalInput.disabled = true;
  addButton.disabled = true;
  for (const control of controllersEl.querySelectorAll("button")) control.disabled = true;
  setBusy(button, true);
  try {
    const response = await fetch("/api/controllers", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ controllers }),
    });
    const body = await response.json();
    if (!response.ok) {
      showError(body.error || "Could not save that User ID.");
      return;
    }
    principalInput.value = "";
    principalInput.classList.remove("invalid");
    busy = false;
    render(body.status);
  } catch {
    showError("Could not save that User ID.");
  } finally {
    busy = false;
    principalInput.disabled = false;
    addButton.disabled = false;
    setBusy(addButton, false);
    if (latest) render(latest);
  }
}

principalInput.addEventListener("input", () => {
  principalInput.classList.remove("invalid");
  pairError.hidden = true;
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;
  const principal = principalInput.value.trim();
  if (!principal) return;
  const current = latest?.controllers || [];
  if (current.includes(principal)) {
    principalInput.classList.add("invalid");
    principalInput.focus();
    return;
  }
  void saveControllers([...current, principal], addButton);
});

addButton.dataset.icon = plusIcon;
refresh();
setInterval(refresh, 3000);
