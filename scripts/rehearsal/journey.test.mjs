import assert from "node:assert/strict";
import { test } from "node:test";
import { checkOffer, journey } from "./m3/journey.mjs";
import { endpoint } from "./worker.mjs";

function terms() {
  return {
    challenge_id: "challenge_" + "1".repeat(32),
    action_policy: "account-creation.standard.v1",
    work_requirement: { expected_hashes: String(2 ** 44) },
    pool_offers: {
      signature: "unit-test",
      offers: [{
        endpoint,
        offer_id: "hydrapool_regtest_fixture",
        reward_policy: {
          selected_destination_basis_points: 9790,
          service_fee_basis_points: 210,
          pool_fee_basis_points: 0,
          service_destination: "service",
        },
      }],
    },
  };
}

test("journey refuses a different hostname before opening a browser", async () => {
  await assert.rejects(journey({ origin: "https://different.invalid" }), assert.AssertionError);
});

test("a signup descriptor cannot authorize a renewal even at the higher work target", () => {
  // Arrange
  const descriptor = terms();
  checkOffer(descriptor, false, "service");

  // Act
  descriptor.work_requirement.expected_hashes = String(2 ** 46);

  // Assert
  assert.throws(() => checkOffer(descriptor, true, "service"));
  assert.throws(() => checkOffer(descriptor, false, "service"));
});

test("journey rejects an unexpected beneficiary or a fee change", () => {
  // Arrange
  const descriptor = terms();

  // Act
  const changed = structuredClone(descriptor);
  changed.pool_offers.offers[0].reward_policy.service_fee_basis_points++;

  // Assert
  assert.throws(() => checkOffer(descriptor, false, "other"));
  assert.throws(() => checkOffer(changed, false, "service"));
});

test("journey refuses an unexpected Stratum endpoint", () => {
  // Arrange
  const descriptor = terms();

  // Act
  descriptor.pool_offers.offers[0].endpoint = "stratum+ssl://other.invalid:3334/";

  // Assert
  assert.throws(() => checkOffer(descriptor, false, "service"));
});
