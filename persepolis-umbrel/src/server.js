import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

const dataDir = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), "..", "data");
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "0.0.0.0";

const app = await createApp({ dataDir });
const server = await app.listen(port, host);
console.log(`${new Date().toISOString()} listening on ${host}:${port}`);
if (app.state.principal) console.log(`${new Date().toISOString()} principal ${app.state.principal}`);
if (app.state.identityError) console.log(`${new Date().toISOString()} identity ${app.state.identityError}`);

const looping = app.loop();
function shutdown() {
  app.stop();
  const timer = setTimeout(() => process.exit(0), 20_000);
  timer.unref();
  looping.finally(() => server.close(() => process.exit(0)));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
await looping;
