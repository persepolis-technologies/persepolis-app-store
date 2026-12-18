import { createServer, connect } from "node:net";

const listenPort = Number(process.env.PORT || 8080);
const targetHost = String(process.env.RELAY_TARGET_HOST || "").trim();
const targetPort = Number(process.env.RELAY_TARGET_PORT || 18080);

if (!targetHost || !Number.isInteger(targetPort) || targetPort <= 0) {
  console.error("Widget relay needs RELAY_TARGET_HOST and RELAY_TARGET_PORT.");
  process.exit(1);
}

const server = createServer((client) => {
  const upstream = connect({ host: targetHost, port: targetPort });
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on("error", close);
  upstream.on("error", close);
  client.pipe(upstream);
  upstream.pipe(client);
});

server.listen(listenPort, "0.0.0.0", () => {
  console.log(`${new Date().toISOString()} widget relay :${listenPort} -> ${targetHost}:${targetPort}`);
});
