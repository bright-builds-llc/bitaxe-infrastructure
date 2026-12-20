import { test } from "node:test";
import assert from "node:assert/strict";
import { envelope, rehearseFleet } from "./fleet.mjs";

test("simulator emits the exact firmware Protobuf frame", () => {
  // Arrange
  const sample = {
    1: 6,
    5: 1,
    6: 1234567,
    7: 23456,
    8: 45432,
    9: 3000,
    10: 14,
    11: 2,
    12: 300,
    13: 1,
    14: "v1",
    15: "601",
  };
  // Act
  const binary = Buffer.from(envelope(sample)).toString("hex");
  // Assert
  assert.equal(
    binary,
    "080628013087ad4b38a0b70140f8e20248b817500e580260ac026801720276317a03363031",
  );
});

test("fleet rehearsal refuses unrelated hosts before invoking the browser", async () => {
  const page = { url: () => "https://other.example.invalid/" };
  await assert.rejects(
    rehearseFleet(page, () => {}),
    /unexpected fleet host/,
  );
});

test("fleet rehearsal refuses an account with existing devices", async () => {
  const page = { url: () => "http://localhost:8787/", evaluate: async () => false };
  await assert.rejects(
    rehearseFleet(page, () => {}),
    /empty test fleet/,
  );
});
