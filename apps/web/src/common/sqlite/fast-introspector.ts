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

import {
  DatabaseIntrospector,
  DatabaseMetadata,
  DatabaseMetadataOptions,
  Kysely,
  SchemaMetadata,
  TableMetadata,
  sql
} from "@streetwriters/kysely";

const MIGRATION_TABLE = "kysely_migration";
const MIGRATION_LOCK_TABLE = "kysely_migration_lock";

type Row = {
  tbl: string;
  ttype: string;
  tsql: string | null;
  name: string;
  type: string;
  nn: number;
  dflt: unknown;
};

/**
 * Drop-in replacement for Kysely's SqliteIntrospector producing exactly the
 * same metadata, but with ONE query instead of 2 per table. The stock one
 * needs ~120 sequential round trips at startup which is unnoticeable over
 * IPC but takes seconds when the database is reached over the network
 * (local server / Tailscale).
 */
export class FastSqliteIntrospector implements DatabaseIntrospector {
  constructor(private readonly db: Kysely<any>) {}

  async getSchemas(): Promise<SchemaMetadata[]> {
    return [];
  }

  async getTables(
    options: DatabaseMetadataOptions = { withInternalKyselyTables: false }
  ): Promise<TableMetadata[]> {
    const { rows } = await sql<Row>`
      select m.name as tbl, m.type as ttype, m.sql as tsql,
             p.name as name, p.type as type, p."notnull" as nn,
             p.dflt_value as dflt
      from sqlite_master m join pragma_table_info(m.name) p
      where m.type in ('table', 'view') and m.name not like 'sqlite_%'
      order by m.name, p.cid`.execute(this.db);

    const tables = new Map<string, TableMetadata>();
    for (const row of rows) {
      if (
        !options.withInternalKyselyTables &&
        (row.tbl === MIGRATION_TABLE || row.tbl === MIGRATION_LOCK_TABLE)
      )
        continue;

      let table = tables.get(row.tbl);
      if (!table) {
        table = { name: row.tbl, isView: row.ttype === "view", columns: [] };
        tables.set(row.tbl, table);
      }
      (table.columns as TableMetadata["columns"][number][]).push({
        name: row.name,
        dataType: row.type,
        isNullable: !row.nn,
        isAutoIncrementing: row.name === autoIncrementColumn(row.tsql),
        hasDefaultValue: row.dflt != null,
        comment: undefined
      });
    }
    return Array.from(tables.values());
  }

  async getMetadata(
    options?: DatabaseMetadataOptions
  ): Promise<DatabaseMetadata> {
    return { tables: await this.getTables(options) };
  }
}

const autoIncrementCache = new Map<string, string | undefined>();
/** same heuristic as Kysely's SqliteIntrospector */
function autoIncrementColumn(tableSql: string | null) {
  if (!tableSql) return undefined;
  if (autoIncrementCache.has(tableSql)) return autoIncrementCache.get(tableSql);
  const column = tableSql
    .split(/[(),]/)
    .find((it) => it.toLowerCase().includes("autoincrement"))
    ?.trimStart()
    .split(/\s+/)?.[0]
    ?.replace(/["`]/g, "");
  autoIncrementCache.set(tableSql, column);
  return column;
}
