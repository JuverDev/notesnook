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

/**
 * JSON with support for binary data & bigints. Used for everything that
 * goes over the local server's WebSocket and for values persisted by the
 * shared key-value store.
 *
 * NOTE: apps/web/src/common/local-server/codec.ts must stay compatible.
 */

const TYPE_KEY = "__nn$t";

export function encode(value: unknown): string {
  return JSON.stringify(value, function (this: any, key: string) {
    const v = this[key];
    // keep undefined (top level, inside arrays & objects) instead of
    // turning it into null/dropping it
    if (v === undefined) return { [TYPE_KEY]: "un" };
    if (v instanceof Uint8Array)
      return { [TYPE_KEY]: "u8", d: Buffer.from(v).toString("base64") };
    if (v instanceof ArrayBuffer)
      return { [TYPE_KEY]: "ab", d: Buffer.from(v).toString("base64") };
    if (ArrayBuffer.isView(v))
      return {
        [TYPE_KEY]: "u8",
        d: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64")
      };
    if (typeof v === "bigint") return { [TYPE_KEY]: "bi", d: v.toString() };
    if (v instanceof Date) return { [TYPE_KEY]: "dt", d: v.toISOString() };
    if (v instanceof Error)
      return { [TYPE_KEY]: "er", d: { message: v.message, name: v.name } };
    return v;
  });
}

export function decode<T = unknown>(text: string): T {
  return JSON.parse(text, (_key, v) => {
    if (!v || typeof v !== "object" || !(TYPE_KEY in v)) return v;
    switch (v[TYPE_KEY]) {
      case "u8":
        return new Uint8Array(Buffer.from(v.d, "base64"));
      case "ab": {
        const buf = Buffer.from(v.d, "base64");
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      }
      case "un":
        return undefined;
      case "bi":
        return BigInt(v.d);
      case "dt":
        return new Date(v.d);
      case "er":
        return Object.assign(new Error(v.d.message), { name: v.d.name });
      default:
        return v;
    }
  });
}
