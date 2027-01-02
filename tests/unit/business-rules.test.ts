import assert from "node:assert/strict";
import { test } from "node:test";
import { isProhibited } from "../../src/lib/ai/guard";
import { isQuoteExpired } from "../../src/lib/validations/rfq";

test("prohibited goods are caught, lookalike product names are not", () => {
  for (const s of ["10 kg of cocaine", "sabu-sabu", "elephant ivory", "Ivory carvings", "ivory", "pangolin scales", "gading gajah"]) assert.equal(isProhibited(s), true, s);
  for (const s of ["Ivory cotton fabric", "tenun Sabu", "shabu-shabu beef", "ivory white tiles", "coconut sugar"]) assert.equal(isProhibited(s), false, s);
});

test("a quotation stays valid through its last day", () => {
  const day = (n: number) => new Date(new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10));
  assert.equal(isQuoteExpired(day(-1)), true);
  assert.equal(isQuoteExpired(day(0)), false);
  assert.equal(isQuoteExpired(day(1)), false);
});
