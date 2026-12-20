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

import { initTRPC } from "@trpc/server";

export type ClientContext = {
  /**
   * Unique id of the client making the call. The Electron window uses
   * `ipc:<webContentsId>` and every remote (browser) connection gets
   * `remote:<uuid>`.
   */
  clientId: string;
  /** true if the call came over the network (local server) */
  remote: boolean;
};

export const t = initTRPC.context<ClientContext>().create();
