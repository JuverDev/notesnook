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

import { z } from "zod";
import path from "node:path";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { t } from "./trpc";
import { decode, encode } from "../local/codec";
import { assertSafeName, localStoreRoot } from "../local/paths";

/**
 * A simple persistent key-value store living in the main process. It
 * replaces the IndexedDB stores the web app normally uses so that the
 * Electron window and remote (browser) clients share the same keys,
 * session & settings.
 *
 * Values travel as encoded strings (see codec.ts) so binary data survives
 * both IPC and the WebSocket transport untouched.
 */
class FileKVStore {
  private data?: Map<string, unknown>;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly filePath: string;

  constructor(name: string) {
    this.filePath = path.join(localStoreRoot(), "kv", `${name}.json`);
  }

  private load() {
    if (this.data) return this.data;
    this.data = new Map();
    if (existsSync(this.filePath)) {
      const entries = decode<[string, unknown][]>(
        readFileSync(this.filePath, "utf-8")
      );
      for (const [key, value] of entries) this.data.set(key, value);
    }
    return this.data;
  }

  private persist() {
    const snapshot = encode(Array.from(this.load().entries()));
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + ".tmp";
      await fs.writeFile(tmp, snapshot, { mode: 0o600 });
      await fs.rename(tmp, this.filePath);
    });
    return this.writeQueue;
  }

  get(key: string) {
    return this.load().get(key);
  }
  getMany(keys: string[]) {
    const data = this.load();
    return keys.map((k) => data.get(k));
  }
  set(key: string, value: unknown) {
    this.load().set(key, value);
    return this.persist();
  }
  setMany(entries: [string, unknown][]) {
    const data = this.load();
    for (const [k, v] of entries) data.set(k, v);
    return this.persist();
  }
  delete(key: string) {
    this.load().delete(key);
    return this.persist();
  }
  deleteMany(keys: string[]) {
    const data = this.load();
    for (const k of keys) data.delete(k);
    return this.persist();
  }
  clear() {
    this.load().clear();
    return this.persist();
  }
  keys() {
    return Array.from(this.load().keys());
  }
  entries() {
    return Array.from(this.load().entries());
  }
  has(key: string) {
    return this.load().has(key);
  }
}

const stores = new Map<string, FileKVStore>();
export function getKVStore(name: string) {
  assertSafeName(name);
  let store = stores.get(name);
  if (!store) {
    store = new FileKVStore(name);
    stores.set(name, store);
  }
  return store;
}

const nameInput = z.object({ name: z.string() });

export const kvRouter = t.router({
  get: t.procedure
    .input(nameInput.extend({ key: z.string() }))
    .query(({ input }) => encode(getKVStore(input.name).get(input.key))),
  getMany: t.procedure
    .input(nameInput.extend({ keys: z.array(z.string()) }))
    .query(({ input }) => encode(getKVStore(input.name).getMany(input.keys))),
  set: t.procedure
    .input(nameInput.extend({ key: z.string(), value: z.string() }))
    .mutation(({ input }) =>
      getKVStore(input.name).set(input.key, decode(input.value))
    ),
  setMany: t.procedure
    .input(nameInput.extend({ entries: z.string() }))
    .mutation(({ input }) =>
      getKVStore(input.name).setMany(
        decode<[string, unknown][]>(input.entries)
      )
    ),
  delete: t.procedure
    .input(nameInput.extend({ key: z.string() }))
    .mutation(({ input }) => getKVStore(input.name).delete(input.key)),
  deleteMany: t.procedure
    .input(nameInput.extend({ keys: z.array(z.string()) }))
    .mutation(({ input }) => getKVStore(input.name).deleteMany(input.keys)),
  clear: t.procedure
    .input(nameInput)
    .mutation(({ input }) => getKVStore(input.name).clear()),
  keys: t.procedure
    .input(nameInput)
    .query(({ input }) => getKVStore(input.name).keys()),
  entries: t.procedure
    .input(nameInput)
    .query(({ input }) => encode(getKVStore(input.name).entries()))
});
