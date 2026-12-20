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

import { app } from "electron";
import path from "node:path";

/** Everything the "local" fork stores lives below this directory. */
export function localStoreRoot() {
  return path.join(app.getPath("userData"), "local-store");
}

const SAFE_NAME = /^[A-Za-z0-9@._\-]+$/;

/**
 * Names (store names, keys used as filenames) come from clients so they
 * must never be able to escape the store directory.
 */
export function assertSafeName(name: string) {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > 255 ||
    name === "." ||
    name === ".." ||
    !SAFE_NAME.test(name)
  )
    throw new Error("Invalid name: " + name);
  return name;
}
