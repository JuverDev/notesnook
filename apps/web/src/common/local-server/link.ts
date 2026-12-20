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

import { TRPCClientError, TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AnyRouter } from "@trpc/server";
import { decode, encode } from "./codec";

/**
 * tRPC link that talks to the desktop app's local server over a WebSocket.
 * Used instead of electron-trpc's ipcLink when the app runs in a browser.
 * See apps/desktop/src/local/server.ts for the other side.
 */

type Method = "query" | "mutation" | "subscription";
type Handlers = {
  onData: (data: unknown) => void;
  onError: (error: { message: string; name?: string }) => void;
  onComplete: () => void;
};
type Request = {
  id: number;
  method: Method;
  path: string;
  input: unknown;
  handlers: Handlers;
};

const MIN_RECONNECT_DELAY = 250;
const MAX_RECONNECT_DELAY = 5000;

function createSessionId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b: number) => b.toString(16).padStart(2, "0")).join(
    ""
  );
}

/**
 * Connections drop all the time on phones (iOS suspends Safari as soon as
 * you leave it). Requests are therefore never failed because of a dropped
 * connection: the client reconnects with the same session id and re-sends
 * everything still pending; the server replays cached responses instead of
 * executing anything twice. If the server itself was restarted (new
 * instance id) the in-memory state is gone and the page reloads.
 */
class LocalServerClient {
  private socket?: WebSocket;
  private ready = false;
  private nextId = 1;
  private instance?: string;
  private reconnectDelay = MIN_RECONNECT_DELAY;
  private reconnectTimeout?: ReturnType<typeof setTimeout>;
  private readonly sessionId = createSessionId();
  private readonly requests = new Map<number, Request>();

  constructor(private readonly url: string) {
    this.connect();
    const wake = () => {
      if (document.visibilityState === "visible") this.connectNow();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
  }

  /** reconnect immediately (e.g. when coming back to the app) */
  private connectNow() {
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING)
    )
      return;
    clearTimeout(this.reconnectTimeout);
    this.reconnectDelay = MIN_RECONNECT_DELAY;
    this.connect();
  }

  private connect() {
    const socket = new WebSocket(
      `${this.url}?session=${encodeURIComponent(this.sessionId)}`
    );
    this.socket = socket;
    this.ready = false;

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const message = decode<{
        hello?: { instance: string };
        id: number;
        result?: unknown;
        data?: unknown;
        error?: { message: string; name?: string };
        complete?: boolean;
      }>(event.data);

      if (message.hello) {
        if (this.instance && this.instance !== message.hello.instance) {
          // desktop app restarted: our database handle & session are gone
          window.location.reload();
          return;
        }
        this.instance = message.hello.instance;
        this.ready = true;
        this.reconnectDelay = MIN_RECONNECT_DELAY;
        for (const request of this.requests.values()) this.send(request);
        return;
      }

      const request = this.requests.get(message.id);
      if (!request) return;

      if (message.error) {
        this.requests.delete(message.id);
        request.handlers.onError(message.error);
      } else if (message.complete) {
        this.requests.delete(message.id);
        request.handlers.onComplete();
      } else if ("data" in message) {
        request.handlers.onData(message.data);
      } else {
        this.requests.delete(message.id);
        request.handlers.onData(message.result);
        request.handlers.onComplete();
      }
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.ready = false;
      // pending requests stay pending and are re-sent after reconnecting
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY);
    };
  }

  private send(request: Request) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(
      encode({
        id: request.id,
        method: request.method,
        path: request.path,
        input: request.input
      })
    );
  }

  request(method: Method, path: string, input: unknown, handlers: Handlers) {
    const request: Request = { id: this.nextId++, method, path, input, handlers };
    this.requests.set(request.id, request);
    this.send(request);
    return request.id;
  }

  stop(id: number) {
    const request = this.requests.get(id);
    if (!request) return;
    this.requests.delete(id);
    if (
      request.method === "subscription" &&
      this.ready &&
      this.socket?.readyState === WebSocket.OPEN
    )
      this.socket.send(encode({ id, method: "subscription.stop", path: request.path }));
  }
}

export function localServerLink<TRouter extends AnyRouter>(): TRPCLink<TRouter> {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const client = new LocalServerClient(`${protocol}//${location.host}/__local/ws`);

  return () =>
    ({ op }) =>
      observable((observer) => {
        const id = client.request(op.type, op.path, op.input, {
          onData: (data) =>
            observer.next({ result: { type: "data", data } as any }),
          onError: (error) =>
            observer.error(
              TRPCClientError.from(
                Object.assign(new Error(error.message), { name: error.name })
              )
            ),
          onComplete: () => observer.complete()
        });
        return () => client.stop(id);
      });
}
