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

import { File, IFileStorage } from "@notesnook/streamable-fs";
import { desktop } from "../common/desktop-bridge";
import { decode, encode } from "../common/local-server/codec";
import { IKVStore } from "./key-value";

/**
 * Stores that live in the desktop app's main process instead of the
 * browser's IndexedDB/OPFS. This is what allows the Electron window and
 * browser clients (local server) to share keys, session & attachments.
 */

export function isDesktopStorageAvailable() {
  return IS_DESKTOP_APP && !!desktop;
}

export class DesktopKVStore implements IKVStore {
  constructor(private readonly name: string) {}

  private get api() {
    if (!desktop) throw new Error("Desktop bridge is not available.");
    return desktop.kv;
  }

  async get<T>(key: string): Promise<T | undefined> {
    return decode<T | undefined>(
      await this.api.get.query({ name: this.name, key })
    );
  }
  async set<T>(key: string, value: T): Promise<void> {
    await this.api.set.mutate({ name: this.name, key, value: encode(value) });
  }
  async setMany(entries: [string, unknown][]): Promise<void> {
    await this.api.setMany.mutate({ name: this.name, entries: encode(entries) });
  }
  async getMany<T>(keys: string[]): Promise<[string, T][]> {
    const values = decode<T[]>(
      await this.api.getMany.query({ name: this.name, keys })
    );
    return keys.map((key, i) => [key, values[i]]);
  }
  async delete(key: string): Promise<void> {
    await this.api.delete.mutate({ name: this.name, key });
  }
  async deleteMany(keys: string[]): Promise<void> {
    await this.api.deleteMany.mutate({ name: this.name, keys });
  }
  async clear(): Promise<void> {
    await this.api.clear.mutate({ name: this.name });
  }
  async keys(): Promise<string[]> {
    return await this.api.keys.query({ name: this.name });
  }
  async values<T>(): Promise<T[]> {
    return (await this.entries<T>()).map(([, value]) => value);
  }
  async entries<T>(): Promise<[string, T][]> {
    return decode<[string, T][]>(
      await this.api.entries.query({ name: this.name })
    );
  }
}

export class DesktopFileStore implements IFileStorage {
  constructor(private readonly store: string) {}

  private get api() {
    if (!desktop) throw new Error("Desktop bridge is not available.");
    return desktop.files;
  }

  async clear(): Promise<void> {
    await this.api.clear.mutate({ store: this.store });
  }
  async setMetadata(filename: string, metadata: File): Promise<void> {
    await this.api.setMetadata.mutate({
      store: this.store,
      filename,
      metadata: encode(metadata)
    });
  }
  async getMetadata(filename: string): Promise<File | undefined> {
    return decode<File | undefined>(
      await this.api.getMetadata.query({ store: this.store, filename })
    );
  }
  async deleteMetadata(filename: string): Promise<void> {
    await this.api.deleteMetadata.mutate({ store: this.store, filename });
  }
  async writeChunk(chunkName: string, data: Uint8Array): Promise<void> {
    await this.api.writeChunk.mutate({
      store: this.store,
      chunkName,
      data: encode(data)
    });
  }
  async deleteChunk(chunkName: string): Promise<void> {
    await this.api.deleteChunk.mutate({ store: this.store, chunkName });
  }
  async readChunk(chunkName: string): Promise<Uint8Array | undefined> {
    return decode<Uint8Array | undefined>(
      await this.api.readChunk.query({ store: this.store, chunkName })
    );
  }
  async listChunks(chunkPrefix: string): Promise<string[]> {
    return await this.api.listChunks.query({
      store: this.store,
      prefix: chunkPrefix
    });
  }
  async chunkSize(chunkName: string): Promise<number> {
    return await this.api.chunkSize.query({ store: this.store, chunkName });
  }
  async list(): Promise<string[]> {
    return await this.api.list.query({ store: this.store });
  }
}
