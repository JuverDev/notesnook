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

import { EVENTS } from "@notesnook/core";
import type { DatabaseUpdatedEvent } from "@notesnook/core";
import { database as db } from "@notesnook/common";
import { desktop } from "../desktop-bridge";

type ChangeEvent = { collection: string; type: string; ids: string[] };

const PUBLISH_DELAY = 100;
const APPLY_DELAY = 250;

let isApplyingRemoteChanges = false;

/**
 * Every client sharing the desktop database runs its own copy of the core.
 * This relays "what changed" (collection + ids, never content) between them
 * and re-emits it locally so lists, sidebars and open editors refresh just
 * like they do after a sync.
 */
export function setupChangeRelay() {
  if (!IS_DESKTOP_APP || !desktop) return;
  const bridge = desktop;

  let outgoing: ChangeEvent[] = [];
  let publishTimeout: ReturnType<typeof setTimeout> | undefined;

  db.eventManager.subscribe(
    EVENTS.databaseUpdated,
    (event: DatabaseUpdatedEvent) => {
      if (isApplyingRemoteChanges) return;
      const change = toChangeEvent(event);
      if (!change) return;
      outgoing.push(change);
      clearTimeout(publishTimeout);
      publishTimeout = setTimeout(() => {
        const events = outgoing;
        outgoing = [];
        bridge.syncEvents.publish.mutate(events).catch(console.error);
      }, PUBLISH_DELAY);
    }
  );

  let incoming: ChangeEvent[] = [];
  let applyTimeout: ReturnType<typeof setTimeout> | undefined;
  bridge.syncEvents.onChanges.subscribe(undefined, {
    onData(events: ChangeEvent[]) {
      incoming.push(...events);
      clearTimeout(applyTimeout);
      applyTimeout = setTimeout(() => {
        const changes = incoming;
        incoming = [];
        applyRemoteChanges(changes).catch(console.error);
      }, APPLY_DELAY);
    }
  });
}

function toChangeEvent(event: DatabaseUpdatedEvent): ChangeEvent | undefined {
  if (event.type === "unlink")
    return { collection: event.collection, type: event.type, ids: [] };
  if (event.type === "upsert")
    return {
      collection: event.collection,
      type: event.type,
      ids: event.item && "id" in event.item ? [event.item.id as string] : []
    };
  return { collection: event.collection, type: event.type, ids: event.ids };
}

async function applyRemoteChanges(changes: ChangeEvent[]) {
  const updatedNotes = new Set<string>();
  const updatedContent = new Set<string>();

  for (const change of changes) {
    if (change.type === "delete" || change.type === "softDelete") {
      // let the editor close tabs of deleted notes etc.
      emitLocally(EVENTS.databaseUpdated, {
        collection: change.collection,
        type: change.type,
        ids: change.ids
      });
    } else if (change.collection === "notes") {
      change.ids.forEach((id) => updatedNotes.add(id));
    } else if (change.collection === "content") {
      change.ids.forEach((id) => updatedContent.add(id));
    }
  }

  for (const id of updatedNotes) {
    const note = await db.notes.note(id);
    if (!note) continue;
    emitLocally(EVENTS.databaseUpdated, {
      collection: "notes",
      type: "update",
      ids: [id],
      item: note
    });
    emitLocally(EVENTS.syncItemMerged, note);
  }

  for (const id of updatedContent) {
    const content = await db.content.get(id);
    if (content) emitLocally(EVENTS.syncItemMerged, content);
  }

  emitLocally(EVENTS.appRefreshRequested);
}

function emitLocally(event: string, ...args: unknown[]) {
  isApplyingRemoteChanges = true;
  try {
    db.eventManager.publish(event, ...args);
  } finally {
    isApplyingRemoteChanges = false;
  }
}
