/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import type { Database, Statement } from "better-sqlite3-multiple-ciphers";
import type { QueryResult } from "@streetwriters/kysely";
import { app } from "electron";
import path from "node:path";
import { t } from "./trpc";

type SQLiteCompatibleType =
  | number
  | string
  | Uint8Array
  | Array<number>
  | bigint
  | null;

class SQLite {
  sqlite?: Database;
  initialized = false;
  preparedStatements: Map<string, Statement<unknown[]>> = new Map();
  retryCounter: Record<string, number> = {};
  extensionsLoaded = false;
  private filePath?: string;

  constructor() {
    console.log("new sqlite worker");
  }

  async open(filename: string) {
    if (this.sqlite) {
      console.error("Database is already initialized");
      return;
    }

    this.filePath =
      filename === ":memory:"
        ? filename
        : path.join(app.getPath("userData"), filename) + ".sql";
    if (!isPathAllowed(this.filePath))
      throw new Error("Database path is not allowed: " + this.filePath);
    this.sqlite = require("better-sqlite3-multiple-ciphers")(
      this.filePath
    ).unsafeMode(true);
    this.sqlite.function("natural_key", (str: string | null) =>
      str ? str.replace(/\d+/g, (n) => n.padStart(10, "0")) : ""
    );
  }

  /**
   * Wrapper function for preparing SQL statements with caching
   * to avoid unnecessary computations.
   */
  async prepare(sql: string): Promise<Statement | undefined> {
    if (!this.sqlite) throw new Error("Database is not initialized.");
    try {
      const cached = this.preparedStatements.get(sql);
      if (cached !== undefined) return cached;

      const prepared = this.sqlite.prepare(sql);
      if (!prepared) return;

      this.preparedStatements.set(sql, prepared);

      // reset retry count on success
      this.retryCounter[sql] = 0;
      return prepared;
    } catch (ex) {
      console.error(ex);

      // statement prepare process can be flaky so retry at least 5 times
      // before giving up.
      if (this.retryCounter[sql] < 5) {
        this.retryCounter[sql] = (this.retryCounter[sql] || 0) + 1;
        console.warn("Failed to prepare statement. Retrying:", sql);
        return this.prepare(sql);
      } else this.retryCounter[sql] = 0;

      if (ex instanceof Error) ex.message += ` (query: ${sql})`;
      throw ex;
    }
  }

  async exec<R>(
    sql: string,
    parameters: SQLiteCompatibleType[] = []
  ): Promise<QueryResult<R>> {
    const prepared = await this.prepare(sql);
    if (!prepared) return { rows: [] };
    try {
      if (prepared.reader) {
        return {
          rows: prepared.all(parameters) as R[]
        };
      } else {
        const { changes, lastInsertRowid } = prepared.run(parameters);
        const numAffectedRows =
          changes !== undefined && changes !== null && !isNaN(changes)
            ? BigInt(changes)
            : undefined;
        return {
          numAffectedRows,
          insertId:
            lastInsertRowid !== undefined && lastInsertRowid !== null
              ? typeof lastInsertRowid === "bigint"
                ? lastInsertRowid
                : BigInt(lastInsertRowid)
              : undefined,
          rows: [] as R[]
        };
      }
    } catch (e) {
      if (e instanceof Error)
        throw rewriteError(e, `${e.message} (query: ${sql})`);
      throw e;
    } finally {
      // Since SQLite 3.48.0 (SQLite3MC v2.0.2) it's not possible to load fts5
      // extensions before database has been decrypting. This is because
      // executing a `SELECT` now accesses the underlying databases resulting in
      // an error. Since FTS5 extensions depend on `SELECT fts5` to load the
      // fts5 API, we must wait decrypt the database before we can load
      // the extensions.
      if (!this.extensionsLoaded && (await this.isDatabaseReady())) {
        this.loadExtensions();
      }
    }
  }

  private loadExtensions() {
    this.sqlite?.loadExtension(
      getExtensionPath("sqlite-better-trigram", "better-trigram")
    );
    this.sqlite?.loadExtension(
      getExtensionPath("sqlite3-fts5-html", "fts5-html")
    );
    this.extensionsLoaded = true;
  }

  async run<R>(
    sql: string,
    parameters?: SQLiteCompatibleType[]
  ): Promise<QueryResult<R>> {
    if (!this.sqlite) throw new Error("No database is not opened.");
    return await this.exec(sql, parameters);
  }

  async close() {
    if (!this.sqlite) return;

    this.preparedStatements.clear();
    this.sqlite.close();
    this.sqlite = undefined;
  }

  async delete() {
    if (!this.filePath) return;

    await this.close();
    await require("node:fs/promises").rm(this.filePath, {
      force: true,
      maxRetries: 5,
      retryDelay: 500
    });
  }

  /**
   * This just executes `SELECT 1` on the database to make sure its ready.
   * On an encrypted database, this will fail until `PRAGMA key` has been
   * called.
   */
  private async isDatabaseReady() {
    // return this.exec(`SELECT 1;`)
    //   .then(() => true)
    //   .catch(() => false);
    if (!this.sqlite) return false;
    try {
      this.sqlite.prepare(`SELECT 1;`).run();
      return true;
    } catch {
      return false;
    }
  }
}

function getExtensionPath(extensionName: string, entryPoint: string) {
  const path = require("path");
  const { statSync } = require("fs");

  const os = process.platform === "win32" ? "windows" : process.platform;
  const packageName = `${extensionName}-${os}-${process.arch}`;
  const extensionSuffix =
    process.platform === "win32"
      ? "dll"
      : process.platform === "darwin"
      ? "dylib"
      : "so";
  let loadablePath = path.join(
    require.resolve(extensionName),
    "..",
    "..",
    packageName,
    `${entryPoint}.${extensionSuffix}`
  );

  if (loadablePath.includes(".asar"))
    loadablePath = loadablePath
      .replace("electron.asar", "app.asar")
      .replace(".asar", ".asar.unpacked");

  if (!statSync(loadablePath, { throwIfNoEntry: false })) {
    throw new Error(`${extensionName} not found at ${loadablePath}.`);
  }
  return loadablePath;
}

function rewriteError(e: Error, message: string) {
  const error = new Error(message);
  error.stack = e.stack;
  error.name = e.name;
  error.cause = e.cause;
  return error;
}

function isPathAllowed(databasePath: string) {
  if (databasePath === ":memory:") return true;
  const base = app.getPath("userData");
  const resolved = path.resolve(databasePath);
  return resolved.startsWith(base + path.sep);
}

// shared instance so all routers have the same (client) context

/**
 * A database opened by the main process can be shared by multiple clients
 * (the Electron window + any number of remote browser clients). Each client
 * runs its own Kysely instance on top of the same single SQLite connection,
 * so we have to make sure that a transaction started by one client is never
 * interleaved with statements from another client.
 */
class SharedDatabase {
  readonly sqlite = new SQLite();
  readonly clients = new Set<string>();
  private transactionOwner?: string;
  private waiters: (() => void)[] = [];

  private async waitForTurn(clientId: string) {
    while (this.transactionOwner && this.transactionOwner !== clientId) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private releaseTransaction() {
    this.transactionOwner = undefined;
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }

  async run(
    clientId: string,
    sql: string,
    parameters?: SQLiteCompatibleType[]
  ) {
    await this.waitForTurn(clientId);

    // Only the first client is responsible for unlocking the database. For
    // everyone else the connection is already decrypted and re-keying it
    // would fail.
    if (this.sqlite.extensionsLoaded && PRAGMA_KEY_REGEX.test(sql))
      return { rows: [] };

    const isBegin = BEGIN_REGEX.test(sql);
    const isEnd = END_REGEX.test(sql);
    try {
      const result = await this.sqlite.run(sql, parameters);
      if (isBegin) this.transactionOwner = clientId;
      return result;
    } finally {
      if (isEnd && this.transactionOwner === clientId)
        this.releaseTransaction();
    }
  }

  isInTransaction(clientId: string) {
    return this.transactionOwner === clientId;
  }

  async disconnect(clientId: string) {
    if (this.transactionOwner === clientId) {
      try {
        await this.sqlite.run("ROLLBACK");
      } catch (e) {
        console.error("Failed to rollback dangling transaction:", e);
      }
      this.releaseTransaction();
    }
    this.clients.delete(clientId);
  }
}

const BEGIN_REGEX = /^\s*begin\b/i;
const END_REGEX = /^\s*(commit|rollback|end)\b/i;
const PRAGMA_KEY_REGEX = /^\s*pragma\s+key\s*=/i;

const databases: Record<string, SharedDatabase> = {};

/**
 * Called by the local server when a remote client goes away so that it
 * doesn't keep a transaction (and therefore the whole database) locked.
 */
export async function disconnectSqliteClient(clientId: string) {
  for (const db of Object.values(databases)) await db.disconnect(clientId);
}

export function isInTransaction(clientId: string) {
  return Object.values(databases).some((db) => db.isInTransaction(clientId));
}

export const sqliteRouter = t.router({
  /**
   * true if the database is already open, decrypted & initialized by some
   * client (normally the Electron window). Remote clients then skip their
   * own initialization (PRAGMAs, migrations, triggers) which would only
   * cost dozens of network round trips.
   */
  isReady: t.procedure
    .input((v) => v)
    .query(({ input }) => {
      const { filePath } = input as { filePath: string };
      return !!databases[filePath]?.sqlite.extensionsLoaded;
    }),
  open: t.procedure
    .input((v) => v)
    .mutation(async ({ input, ctx }) => {
      const { filePath } = input as { filePath: string };
      if (!databases[filePath]) {
        const db = new SharedDatabase();
        await db.sqlite.open(filePath);
        databases[filePath] = db;
      }
      databases[filePath].clients.add(ctx.clientId);
      return filePath;
    }),
  run: t.procedure
    .input((v) => v)
    .mutation(async ({ input, ctx }) => {
      const { id, sql, parameters } = input as {
        id: string;
        sql: string;
        parameters?: SQLiteCompatibleType[];
      };
      const db = databases[id];
      if (!db) throw new Error("Database not found for id: " + id);
      return await db.run(ctx.clientId, sql, parameters);
    }),
  close: t.procedure
    .input((v) => v)
    .mutation(async ({ input, ctx }) => {
      const { id } = input as { id: string };
      const db = databases[id];
      if (!db) throw new Error("Database not found for id: " + id);
      await db.disconnect(ctx.clientId);
      // keep the connection alive as long as someone is still using it
      if (db.clients.size > 0) return;
      await db.sqlite.close();
      delete databases[id];
    }),
  delete: t.procedure
    .input((v) => v)
    .mutation(async ({ input, ctx }) => {
      const { id } = input as { id: string };
      const db = databases[id];
      if (!db) throw new Error("Database not found for id: " + id);
      if (ctx.remote)
        throw new Error("Remote clients are not allowed to delete databases.");
      await db.sqlite.delete();
      delete databases[id];
    })
});

app.on("before-quit", async () => {
  for (const db of Object.values(databases)) {
    try {
      await db.sqlite.close();
    } catch (e) {
      console.error("Error closing database:", e);
    }
  }
});
