import assert from "node:assert/strict";
import test from "node:test";
import { customerActivityWindows } from "../lib/control-center/customer-activity";

const week = {
  since: "2026-10-19", until: "2026-10-23", active_users: 20, interviews: 6,
  validated_customers: 5, solution_tests: 6, commitments: 0,
};
test("full observations retain their own end date and partial ranges use live activity", () => {
  const windows = customerActivityWindows("2026-10-18T19:00:00Z", "2026-10-26T20:00:00Z", [week]);
  assert.deepEqual(windows.map(w => [w.since, w.until, w.observation?.active_users]), [
    ["2026-10-19", "2026-10-23", 20], ["2026-10-24", "2026-10-25", undefined],
    ["2026-10-26", "2026-10-27", undefined],
  ]);
  for (const [start, end] of [
    ["2026-10-18T19:00:00.001Z", "2026-10-23T19:00:00Z"],
    ["2026-10-18T19:00:00Z", "2026-10-23T18:59:59Z"],
    ["2026-10-23T19:00:00Z", "2026-10-25T19:00:00Z"],
  ]) assert.equal(customerActivityWindows(start, end, [week])[0].observation, undefined);
});
