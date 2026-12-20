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
 * Browser counterpart of apps/desktop/src/local/codec.ts. JSON with support
 * for binary data & bigints. Both implementations MUST stay compatible.
 */

const TYPE_KEY = "__nn$t";

function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function fromBase64(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encode(value: unknown): string {
  return JSON.stringify(value, function (this: any, key: string) {
    const v = this[key];
    // keep undefined (top level, inside arrays & objects) instead of
    // turning it into null/dropping it
    if (v === undefined) return { [TYPE_KEY]: "un" };
    if (v instanceof Uint8Array) return { [TYPE_KEY]: "u8", d: toBase64(v) };
    if (v instanceof ArrayBuffer)
      return { [TYPE_KEY]: "ab", d: toBase64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v))
      return {
        [TYPE_KEY]: "u8",
        d: toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
      };
    if (typeof v === "bigint") return { [TYPE_KEY]: "bi", d: v.toString() };
    if (v instanceof Date) return { [TYPE_KEY]: "dt", d: v.toISOString() };
    if (typeof CryptoKey !== "undefined" && v instanceof CryptoKey)
      throw new Error(
        "CryptoKeys cannot be stored in the shared (local server) store."
      );
    return v;
  });
}

export function decode<T = unknown>(text: string): T {
  return JSON.parse(text, (_key, v) => {
    if (!v || typeof v !== "object" || !(TYPE_KEY in v)) return v;
    switch (v[TYPE_KEY]) {
      case "u8":
        return fromBase64(v.d);
      case "ab":
        return fromBase64(v.d).buffer;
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
