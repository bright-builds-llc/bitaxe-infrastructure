// The web and Stratum sockets live inside a trial namespace. Never fall back to a pilot backend.
import assert from "node:assert/strict";
import { createServer, connect } from "node:net";
import { chmodSync } from "node:fs";
import { hostname } from "../rehearsal/worker.mjs";

function directory(root) {
  assert(/^\/(?:run\/bitaxe-m4|tmp\/fleet-m3\.[A-Za-z0-9]{8})$/.test(root), "Invalid socket directory");
  return root;
}

/** Render substitutions for the existing TLS virtual host and Gate stream only. */
export function routes(root) {
  directory(root);
  return {
    http: `
    location = /api/relay {
        if ($request_uri != "/api/relay") { return 404; }
        if ($request_method != GET) { return 405; }
        if ($http_upgrade !~* "^websocket$") { return 404; }
        proxy_http_version 1.1;
        proxy_set_header Host ${hostname};
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_pass http://127.0.0.1:8787;
    }
    location / {
        if ($host != ${hostname}) { return 404; }
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_set_header Upgrade "";
        proxy_buffering off;
        proxy_read_timeout 20m;
        proxy_pass http://unix:${root}/browser.sock;
    }`,
    stream: `proxy_pass unix:${root}/worker.sock;\n    proxy_timeout 120s;`,
  };
}

/** Forward one named socket to a fixed loopback service. Stop closes existing streams too. */
export async function bridge(root, name, port) {
  assert(["browser", "worker"].includes(name));
  assert(Number.isInteger(port) && port > 1024 && port <= 65535);
  const path = directory(root) + "/" + name + ".sock";
  const pairs = new Set();
  const server = createServer((client) => {
    const backend = connect(port, "127.0.0.1");
    function stop() {
      client.destroy();
      backend.destroy();
      pairs.delete(stop);
    }
    pairs.add(stop);
    for (const socket of [client, backend]) {
      socket.once("error", stop);
      socket.once("close", stop);
    }
    client.pipe(backend).pipe(client);
  });
  server.maxConnections = name === "worker" ? 1 : 32;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  // The directory outside the container must restrict traversal to its operator and TLS proxy.
  chmodSync(path, 0o660);
  return () =>
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      for (const stop of pairs) stop();
    });
}
