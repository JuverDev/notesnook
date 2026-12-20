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

import { IndexedDBKVStore } from "../../interfaces/key-value";
import {
  DesktopFileStore,
  DesktopKVStore,
  isDesktopStorageAvailable
} from "../../interfaces/desktop-stores";
import { OriginPrivateFileSystem } from "../../interfaces/file-store";
import { isFeatureSupported } from "../../utils/feature-check";
import { IS_REMOTE_CLIENT } from "./env";

const FLAGS_STORE = "local-fork";
const MIGRATED_FLAG = "migratedFromBrowserStorage";

/** IndexedDB stores the stock desktop app uses: [database, objectStore] */
const KV_STORES: [string, string][] = [
  ["Notesnook", "keyvaluepairs"],
  ["KeyChain-metadata", "metadata"],
  ["KeyChain-secrets", "secrets"]
];
const FILE_STORE = "streamable-fs";

/**
 * One-time migration for existing desktop installs: copies everything the
 * stock app kept in the Electron window's IndexedDB/OPFS (session, database
 * key, settings, attachments) into the main-process stores shared by all
 * clients. The original browser storage is left untouched.
 */
export async function migrateToSharedStores() {
  if (!isDesktopStorageAvailable() || IS_REMOTE_CLIENT) return;

  const flags = new DesktopKVStore(FLAGS_STORE);
  if (await flags.get<boolean>(MIGRATED_FLAG)) return;

  console.log("[local] migrating browser storage to shared stores...");

  for (const [database, store] of KV_STORES) {
    if (!(await databaseExists(database))) continue;
    let entries = await new IndexedDBKVStore(database, store)
      .entries()
      .then((e) => e as unknown as [string, unknown][])
      .catch((e) => {
        console.warn("[local] could not read", database, e);
        return [] as [string, unknown][];
      });
    if (entries.length === 0) continue;
    if (database === "KeyChain-metadata")
      entries = await migrateKeyChainMetadata(entries);
    else
      entries = entries.filter(([key, value]) => {
        // legacy per-user CryptoKeys (only relevant for cloud sync, which
        // this fork doesn't do) can't leave the browser
        if (value instanceof CryptoKey) {
          console.warn("[local] skipping CryptoKey", key, "in", database);
          return false;
        }
        return true;
      });
    // throws on values that can't leave the browser (e.g. CryptoKeys) -
    // better to fail loudly than to lose the database key.
    await new DesktopKVStore(database).setMany(entries);
    console.log("[local] migrated", entries.length, "entries from", database);
  }

  if ((await databaseExists(FILE_STORE)) && isFeatureSupported("opfs")) {
    const metadata = await new IndexedDBKVStore(FILE_STORE, FILE_STORE)
      .entries()
      .then((e) => e as unknown as [string, unknown][])
      .catch(() => [] as [string, unknown][]);
    const source = new OriginPrivateFileSystem(FILE_STORE);
    const target = new DesktopFileStore(FILE_STORE);
    for (const [filename, meta] of metadata) {
      await target.setMetadata(filename, meta as any);
    }
    for (const chunk of await source.list()) {
      const data = await source.readChunk(chunk);
      if (data) await target.writeChunk(chunk, data);
    }
    console.log("[local] migrated", metadata.length, "attachments");
  }

  await flags.set(MIGRATED_FLAG, true);
}

/**
 * Without an OS keyring the stock app keeps its master key wrapped with a
 * non-extractable CryptoKey ("wrappingKey") in IndexedDB. CryptoKeys can't
 * be moved out of the browser, so we unwrap the master key and store it as
 * "rawKey" (see KeyStore). The secrets stay encrypted with the very same
 * master key, so they can be copied as-is.
 */
async function migrateKeyChainMetadata(entries: [string, unknown][]) {
  const map = new Map(entries);
  const wrappingKey = map.get("wrappingKey");
  const wrappedKey = map.get("key");
  if (!(wrappingKey instanceof CryptoKey) || !(wrappedKey instanceof ArrayBuffer))
    return entries;

  const masterKey = await window.crypto.subtle.unwrapKey(
    "raw",
    wrappedKey,
    wrappingKey,
    "AES-KW",
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
  map.delete("wrappingKey");
  map.delete("key");
  map.set("rawKey", await window.crypto.subtle.exportKey("raw", masterKey));
  return Array.from(map.entries());
}

async function databaseExists(name: string) {
  if (!("databases" in indexedDB)) return true;
  const databases = await indexedDB.databases();
  return databases.some((db) => db.name === name);
}
