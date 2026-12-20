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
import { EventEmitter } from "node:events";
import { observable } from "@trpc/server/observable";
import { t } from "./trpc";

/**
 * Relays "something changed in the database" notifications between the
 * clients sharing the database (Electron window + remote browsers) so they
 * can refresh their UI. Only collection names & ids are relayed, never
 * the data itself; every client re-reads changes from the database.
 */
export type ChangeEvent = {
  collection: string;
  type: string;
  ids: string[];
};

type Envelope = { source: string; events: ChangeEvent[] };

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

const changeEvent = z.object({
  collection: z.string().max(64),
  type: z.string().max(64),
  ids: z.array(z.string().max(128)).max(5000)
});

export const syncEventsRouter = t.router({
  whoami: t.procedure.query(({ ctx }) => ctx),
  publish: t.procedure
    .input(z.array(changeEvent).max(1000))
    .mutation(({ input, ctx }) => {
      emitter.emit("changes", { source: ctx.clientId, events: input });
    }),
  onChanges: t.procedure.subscription(({ ctx }) =>
    observable<ChangeEvent[]>((emit) => {
      const listener = (envelope: Envelope) => {
        if (envelope.source === ctx.clientId) return;
        emit.next(envelope.events);
      };
      emitter.on("changes", listener);
      return () => {
        emitter.off("changes", listener);
      };
    })
  )
});
