import assert from "node:assert/strict";
import test from "node:test";
import { password } from "../../src/lib/validations/form";

function passwordErrors(value: string) {
  const result = password.safeParse(value);
  assert.equal(result.success, false);
  return result.error.issues.map((issue) => issue.message);
}

test("password validation identifies each unmet requirement", () => {
  assert.deepEqual(passwordErrors("abc123"), ["passwordMin"]);
  assert.deepEqual(passwordErrors(`${"a".repeat(128)}1`), ["passwordMax"]);
  assert.deepEqual(passwordErrors("12345678"), ["passwordLetter"]);
  assert.deepEqual(passwordErrors("passwordonly"), ["passwordNumber"]);
  assert.equal(password.safeParse("password1").success, true);
});
