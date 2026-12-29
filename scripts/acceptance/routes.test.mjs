import { test } from "node:test";
import assert from "node:assert/strict";
import { routes } from "./routes.mjs";

test("only the exact pilot relay goes to the paired service", () => {
  const { http, stream } = routes("/run/bitaxe-m4");
  assert.equal((http.match(/:8787/g) ?? []).length, 1);
  const split = http.indexOf("location / {");
  assert.match(http.slice(0, split), /location = \/api\/relay/);
  assert.match(http.slice(0, split), /proxy_pass http:\/\/127\.0\.0\.1:8787/);
  assert.match(http.slice(split), /unix:\/run\/bitaxe-m4\/browser\.sock/);
  assert.doesNotMatch(http.slice(split), /127\.0\.0\.1/);
  assert.match(stream, /unix:\/run\/bitaxe-m4\/worker\.sock/);
  assert.doesNotMatch(stream, /3333|3336|3337|127\.0\.0\.1/);
});

test("routing refuses arbitrary sockets, configuration injection and other networks", () => {
  for (const root of [
    "/var/run/docker.sock",
    "/run/bitaxe-m4/..",
    "/tmp/fleet-m3.a",
    "/run/bitaxe-m4; proxy_pass invalid",
    "/run/production",
    "",
  ]) {
    assert.throws(() => routes(root));
  }
});
