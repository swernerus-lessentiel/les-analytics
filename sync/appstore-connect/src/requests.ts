// Analytics report requests and reports.
//
// A report *request* must exist for the app before Apple generates anything: ONE_TIME_SNAPSHOT
// gives the history, ONGOING new data every day. One request produces every analytics report.
// Creating one needs an Admin key; the first data arrives 24-48 hours later.

import { ApiError, type Client, type Resource } from "./client.js";

export const ACCESS_TYPES = ["ONE_TIME_SNAPSHOT", "ONGOING"] as const;
export type AccessType = (typeof ACCESS_TYPES)[number];
export const GRANULARITIES = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

export const accessType = (r: Resource): string => r.attributes.accessType;
export const isStopped = (r: Resource): boolean => Boolean(r.attributes.stoppedDueToInactivity);

export function findRequests(client: Client, appId: string): Promise<Resource[]> {
  return client.getAll(`/apps/${appId}/analyticsReportRequests`);
}

export async function createRequest(client: Client, appId: string, access: AccessType): Promise<Resource> {
  const body = {
    data: {
      type: "analyticsReportRequests",
      attributes: { accessType: access },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  };
  return (await client.request("POST", "/analyticsReportRequests", { body })).data;
}

/** Access types with no request that Apple still runs. */
export function missingAccessTypes(reqs: Resource[]): AccessType[] {
  const active = new Set(reqs.filter((r) => !isStopped(r)).map(accessType));
  return ACCESS_TYPES.filter((a) => !active.has(a));
}

/** Creates a request for each access type without an active one (and a snapshot anyway with
 * `newSnapshot`). Returns the requests created and the errors (Apple may refuse some). */
export async function createMissing(
  client: Client,
  appId: string,
  newSnapshot = false,
): Promise<{ created: Resource[]; errors: string[] }> {
  const todo = missingAccessTypes(await findRequests(client, appId));
  if (newSnapshot && !todo.includes("ONE_TIME_SNAPSHOT")) todo.unshift("ONE_TIME_SNAPSHOT");
  const created: Resource[] = [];
  const errors: string[] = [];
  for (const access of todo) {
    try {
      created.push(await createRequest(client, appId, access));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      errors.push(`Could not create ${access} request: ${err.message}`);
    }
  }
  return { created, errors };
}

export function listReports(client: Client, requestId: string): Promise<Resource[]> {
  return client.getAll(`/analyticsReportRequests/${requestId}/reports`);
}

/** A report name with case, spacing and punctuation ignored: "App Opt-In" -> "app opt in". */
export function normName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** The folder name of a report in the data directory: "App Opt In" -> "app-opt-in". */
export function reportSlug(name: string): string {
  return normName(name).replace(/ /g, "-");
}

/** The report named one of `names` (case, spacing and punctuation ignored), trying them in order. */
export function matchReport(reports: Resource[], names: string[]): Resource | undefined {
  const byName = new Map(reports.map((r) => [normName(r.attributes.name), r]));
  for (const name of names) {
    const found = byName.get(normName(name));
    if (found) return found;
  }
  return undefined;
}

/** Requests in the order their files should be fetched: ongoing first (its files expire first). */
export function ongoingFirst(reqs: Resource[]): Resource[] {
  return [...reqs].sort((a, b) => Number(accessType(a) !== "ONGOING") - Number(accessType(b) !== "ONGOING"));
}
