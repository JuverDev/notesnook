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
 * true when the desktop build of the app is running in a regular browser,
 * served by the Electron app's local server (e.g. reached over Tailscale)
 * instead of inside the Electron window.
 */
export const IS_REMOTE_CLIENT =
  typeof IS_DESKTOP_APP !== "undefined" &&
  IS_DESKTOP_APP &&
  typeof globalThis !== "undefined" &&
  !("electronTRPC" in globalThis);

/**
 * For browser clients: true if the desktop app already opened & initialized
 * the given database, so this client can skip its own initialization.
 */
export async function isAlreadyInitializedOnServer(filePath: string) {
  if (!IS_REMOTE_CLIENT) return false;
  const { desktop } = await import("../desktop-bridge");
  try {
    return !!(await desktop?.sqlite.isReady.query({ filePath }));
  } catch {
    return false;
  }
}
