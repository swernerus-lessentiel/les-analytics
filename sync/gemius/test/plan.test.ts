import assert from "node:assert/strict";
import { test } from "node:test";
import type { Period } from "../src/market.js";
import { normalisePeriods, periodDay } from "../src/market.js";
import { periodsInRange, planChunks } from "../src/plan.js";

const day = (d: string, extra: Partial<Period> = {}): Period => ({
  id: `day_${d.replaceAll("-", "")}`,
  periodType: "day",
  firstDay: d,
  lastDay: d,
  published: true,
  availablePlatforms: [],
  ...extra,
});

const days = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"].map((d) => day(d));

test("plan: runs of missing periods, split at gaps, size and platform changes", () => {
  const stored = new Set(["day_20260103|a", "day_20260103|b", "day_20260101|a"]);
  const plan = planChunks(days, ["a", "b"], ["pc"], (p, n) => stored.has(`${p}|${n}`), 2);
  assert.deepEqual(
    plan.chunks.map((c) => [c.periods.map((p) => p.firstDay.slice(-2)).join(" "), c.nodes.join()]),
    [
      ["01 02", "a,b"], // 1 Jan misses only b, 2 Jan both: the request asks both
      ["04 05", "a,b"],
      ["06", "a,b"], // at most 2 periods per request
    ],
  );

  const withPlatforms = [
    day("2026-01-01", { availablePlatforms: ["pc", "mobile"] }),
    day("2026-01-02", { availablePlatforms: ["pc"] }),
    day("2026-01-03", { availablePlatforms: ["tv"] }),
    day("2026-01-04", { published: false }),
  ];
  const p2 = planChunks(withPlatforms, ["a"], ["pc", "mobile"], () => false, 31);
  assert.deepEqual(p2.chunks.map((c) => c.platforms.join("+")), ["pc+mobile", "pc"]);
  assert.deepEqual(p2.noPlatform.map((p) => p.firstDay), ["2026-01-03"]);
  assert.deepEqual(p2.unpublished.map((p) => p.firstDay), ["2026-01-04"]);
});

test("plan: nodes split into batches of maxNodes, in the order given", () => {
  const plan = planChunks(days.slice(0, 2), ["e", "d", "c", "b", "a"], ["pc"], (p, n) => p === "day_20260102" && n === "a", 31, 2);
  assert.deepEqual(
    plan.chunks.map((c) => `${c.periods.length} ${c.nodes.join()}`),
    ["2 e,d", "2 c,b", "2 a"], // a misses 1 Jan only: still in the run's request
  );
});

test("periods: range overlap, normalisation, period ids", () => {
  const periods = normalisePeriods({
    results: [
      { id: "week_20251229", periodType: "week", firstDay: "2025-12-29", published: true },
      { id: "month_20260201", periodType: "month", firstDay: "2026-02-01" },
      { id: "year_2026", periodType: "year", firstDay: "2026-01-01" },
    ],
  });
  assert.deepEqual(periods.map((p) => `${p.id} ${p.lastDay}`), ["month_20260201 2026-02-28", "week_20251229 2026-01-04"]);
  assert.equal(periodsInRange(periods, "week", "2026-01-01").length, 1);
  assert.equal(periodsInRange(periods, "week", "2026-01-05").length, 0);
  assert.equal(periodsInRange(periods, "month", "2026-01-01", "2026-01-31").length, 0);
  assert.equal(periodDay("day_20260107"), "2026-01-07");
  assert.equal(periodDay("2026-01-07"), "2026-01-07");
  assert.equal(periodDay("2026-W02"), undefined);
});
