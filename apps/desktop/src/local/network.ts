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

import { session } from "electron";

const ALLOWED_HOSTS = new Set([
  "app.notesnook.com", // served locally by the custom protocol handler
  "localhost",
  "127.0.0.1",
  "[::1]"
]);

/**
 * "100% local" mode: no request ever leaves this machine. This blocks
 * sync, login, update checks, announcements, telemetry and also remote
 * images embedded in notes.
 */
export function blockExternalRequests() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (details, callback) => {
      let allowed = false;
      try {
        allowed = ALLOWED_HOSTS.has(new URL(details.url).hostname);
      } catch {
        allowed = false;
      }
      if (!allowed) console.info("[local] blocked request to", details.url);
      callback({ cancel: !allowed });
    }
  );
}
