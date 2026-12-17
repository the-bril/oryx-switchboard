import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  apiKeys,
  auditLogs,
  combos,
  models,
  providerAccounts,
  sessions,
  usageLogs,
  users,
  wireguardGateways,
} from "./schema.js";

describe("@oryx/database schema & migrations", () => {
  it("exports all core SQLite/D1 tables", () => {
    const tableNames = [
      users,
      sessions,
      providerAccounts,
      models,
      combos,
      apiKeys,
      wireguardGateways,
      usageLogs,
      auditLogs,
    ].map((t) => getTableName(t));

    expect(tableNames).toEqual([
      "users",
      "sessions",
      "provider_accounts",
      "models",
      "combos",
      "api_keys",
      "wireguard_gateways",
      "usage_logs",
      "audit_logs",
    ]);
  });

  it("has generated SQL migration matching schema", () => {
    const migDir = resolve(process.cwd(), "migrations");
    expect(existsSync(migDir)).toBe(true);
    const sqlFiles = readdirSync(migDir).filter((f) => f.endsWith(".sql"));
    expect(sqlFiles.length).toBeGreaterThanOrEqual(1);
    const sqlContent = readFileSync(resolve(migDir, sqlFiles[0]!), "utf8");
    expect(sqlContent).toContain("CREATE TABLE `provider_accounts`");
    expect(sqlContent).toContain("CREATE TABLE `api_keys`");
  });
});
