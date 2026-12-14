// Which trendStats requests a sync makes: the published periods in the date range that miss at
// least one node, grouped into runs of consecutive periods, each run split into batches of nodes
// (one request each).

import type { PeriodType } from "./config.js";
import type { Period } from "./market.js";

/** Periods per request: a month of days, a quarter of weeks, a year of months. */
export const MAX_PERIODS: Record<PeriodType, number> = { day: 31, week: 13, month: 12 };

/** Nodes per request: the API accepts at most 1000 in `publishers`. */
export const MAX_NODES = 1000;

export interface Chunk {
  periodType: PeriodType;
  periods: Period[];
  nodes: string[]; // the nodes missing in at least one of the periods
  platforms: string[];
}

export interface Plan {
  chunks: Chunk[];
  /** Periods in the range not published yet (not fetched). */
  unpublished: Period[];
  /** Periods where none of the configured platforms is available (not fetched). */
  noPlatform: Period[];
  /** Periods in the range that are published, stored or not. */
  inRange: Period[];
}

/** Periods of the type overlapping [from, to] (to: no upper bound when undefined). */
export function periodsInRange(periods: Period[], type: PeriodType, from: string, to?: string): Period[] {
  return periods.filter((p) => p.periodType === type && p.lastDay >= from && (!to || p.firstDay <= to));
}

/** The platforms requested for a period: the configured ones it has (all of them if the API
 * doesn't say which are available). */
export function platformsFor(period: Period, platforms: string[]): string[] {
  if (!period.availablePlatforms.length) return platforms;
  return platforms.filter((p) => period.availablePlatforms.includes(p));
}

export function planChunks(
  periods: Period[], // of one type, in the range
  nodes: string[],
  platforms: string[],
  isStored: (periodId: string, node: string) => boolean,
  maxPeriods: number,
  maxNodes = MAX_NODES,
): Plan {
  const plan: Plan = { chunks: [], unpublished: [], noPlatform: [], inRange: [] };
  let current: Chunk | undefined;
  let inCurrent = new Set<string>();
  for (const period of [...periods].sort((a, b) => a.firstDay.localeCompare(b.firstDay))) {
    if (!period.published) {
      plan.unpublished.push(period);
      current = undefined;
      continue;
    }
    plan.inRange.push(period);
    const missing = nodes.filter((n) => !isStored(period.id, n));
    const plats = platformsFor(period, platforms);
    if (missing.length && !plats.length) plan.noPlatform.push(period);
    if (!missing.length || !plats.length) {
      current = undefined; // a gap: the next missing period starts a new request
      continue;
    }
    const samePlatforms = current && current.platforms.join() === plats.join();
    if (!current || !samePlatforms || current.periods.length >= maxPeriods) {
      current = { periodType: period.periodType, periods: [], nodes: [], platforms: plats };
      plan.chunks.push(current);
      inCurrent = new Set();
    }
    current.periods.push(period);
    for (const n of missing) {
      if (!inCurrent.has(n)) {
        inCurrent.add(n);
        current.nodes.push(n);
      }
    }
  }
  const order = new Map(nodes.map((n, i) => [n, i]));
  plan.chunks = plan.chunks.flatMap((c) => {
    c.nodes.sort((a, b) => order.get(a)! - order.get(b)!);
    const batches: Chunk[] = [];
    for (let i = 0; i < c.nodes.length; i += maxNodes) batches.push({ ...c, nodes: c.nodes.slice(i, i + maxNodes) });
    return batches;
  });
  return plan;
}
