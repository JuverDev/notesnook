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
import { t } from "./trpc";
import { decode, encode } from "../local/codec";
import { assertSafeName, localStoreRoot } from "../local/paths";
import { getKVStore } from "./kv";

/**
 * Attachment storage shared by all clients. Chunks (already encrypted by
 * the web app) are plain files on disk; metadata lives in the shared
 * key-value store. Mirrors the OPFS store used by the web app.
 */
function chunksDir(store: string) {
  return path.join(localStoreRoot(), "files", assertSafeName(store));
}
function chunkPath(store: string, chunkName: string) {
  return path.join(chunksDir(store), assertSafeName(chunkName));
}
function metadataStore(store: string) {
  return getKVStore(`${assertSafeName(store)}-metadata`);
}

async function listDir(store: string) {
  try {
    return (await fs.readdir(chunksDir(store))).filter(
      (f) => !f.endsWith(".tmp")
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

const storeInput = z.object({ store: z.string() });
const chunkInput = storeInput.extend({ chunkName: z.string() });
const fileInput = storeInput.extend({ filename: z.string() });

export const filesRouter = t.router({
  clear: t.procedure.input(storeInput).mutation(async ({ input }) => {
    await fs.rm(chunksDir(input.store), { recursive: true, force: true });
    await metadataStore(input.store).clear();
  }),
  setMetadata: t.procedure
    .input(fileInput.extend({ metadata: z.string() }))
    .mutation(({ input }) =>
      metadataStore(input.store).set(input.filename, decode(input.metadata))
    ),
  getMetadata: t.procedure
    .input(fileInput)
    .query(({ input }) =>
      encode(metadataStore(input.store).get(input.filename))
    ),
  deleteMetadata: t.procedure
    .input(fileInput)
    .mutation(({ input }) => metadataStore(input.store).delete(input.filename)),
  writeChunk: t.procedure
    .input(chunkInput.extend({ data: z.string() }))
    .mutation(async ({ input }) => {
      const data = decode<Uint8Array>(input.data);
      if (!(data instanceof Uint8Array)) throw new Error("Invalid chunk.");
      const file = chunkPath(input.store, input.chunkName);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file + ".tmp", data, { mode: 0o600 });
      await fs.rename(file + ".tmp", file);
    }),
  deleteChunk: t.procedure.input(chunkInput).mutation(async ({ input }) => {
    await fs.rm(chunkPath(input.store, input.chunkName), { force: true });
  }),
  readChunk: t.procedure.input(chunkInput).query(async ({ input }) => {
    try {
      return encode(
        new Uint8Array(await fs.readFile(chunkPath(input.store, input.chunkName)))
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT")
        return encode(undefined);
      throw e;
    }
  }),
  chunkSize: t.procedure.input(chunkInput).query(async ({ input }) => {
    try {
      return (await fs.stat(chunkPath(input.store, input.chunkName))).size;
    } catch {
      return 0;
    }
  }),
  listChunks: t.procedure
    .input(storeInput.extend({ prefix: z.string() }))
    .query(async ({ input }) =>
      (await listDir(input.store)).filter((f) => f.startsWith(input.prefix))
    ),
  list: t.procedure
    .input(storeInput)
    .query(({ input }) => listDir(input.store))
});
