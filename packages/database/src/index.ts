import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema.js";

export type OryxDatabase = DrizzleD1Database<typeof schema>;

export function createDatabase(d1: D1Database): OryxDatabase {
  return drizzle(d1, { schema });
}

export * from "./schema.js";
export { eq, and, or, desc, asc, gt, gte, lt, lte, like, sql, isNull, inArray } from "drizzle-orm";
