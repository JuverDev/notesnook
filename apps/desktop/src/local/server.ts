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

import http from "node:http";
import zlib from "node:zlib";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { URL } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import type { Observable, Unsubscribable } from "@trpc/server/observable";
import { router } from "../api";
import { t, ClientContext } from "../api/trpc";
import {
  disconnectSqliteClient,
  isInTransaction
} from "../api/sqlite-kysely";
import { config } from "../utils/config";
import { isDevelopment } from "../utils";
import { decode, encode } from "./codec";
import { isAllowedForRemote } from "./remote-policy";
import { localStoreRoot } from "./paths";
import { getKVStore } from "../api/kv";

const COOKIE_NAME = "nn_local_token";
const WS_PATH = "/__local/ws";
const DEV_SERVER = "http://localhost:3000";
const STATIC_ROOT = path.resolve(
  path.join(__dirname, isDevelopment() ? "../public" : "")
);

const MIME_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  json: "application/json",
  webmanifest: "application/manifest+json",
  js: "application/javascript",
  mjs: "application/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  ttf: "font/ttf",
  woff: "font/woff",
  woff2: "font/woff2",
  wasm: "application/wasm",
  txt: "text/plain; charset=utf-8",
  map: "application/json"
};

// The browser must not talk to anything but this server (100% local fork).
const CONTENT_SECURITY_POLICY = [
  "connect-src 'self' blob: data:",
  "frame-ancestors 'none'"
].join("; ");

const WEB_MANIFEST = {
  name: "Notesnook",
  short_name: "Notesnook",
  description: "Your private note taking space",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "any",
  background_color: "#1f1f1f",
  theme_color: "#1f1f1f",
  icons: [
    { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
    { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" },
    {
      src: "/android-chrome-maskable-512x512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable"
    }
  ]
};

type ClientMessage = {
  id: number;
  method: "query" | "mutation" | "subscription" | "subscription.stop";
  path: string;
  input?: unknown;
};

let server: http.Server | undefined;

export function getLocalServerToken() {
  let token = config.localServerToken;
  if (!token) {
    token = randomBytes(24).toString("base64url");
    config.localServerToken = token;
  }
  return token;
}

export function getLocalServerUrl() {
  return `http://${config.localServerHost}:${
    config.localServerPort
  }/?token=${getLocalServerToken()}`;
}

export async function startLocalServer() {
  if (server || !config.localServerEnabled) return;

  const token = getLocalServerToken();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024 * 1024
  });

  server = http.createServer((req, res) => {
    handleHttpRequest(req, res, token).catch((e) => {
      console.error("[local-server] request failed:", e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== WS_PATH || !isAuthorized(req, token) || !isSameOrigin(req)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) =>
      handleConnection(ws, url.searchParams.get("session"))
    );
  });

  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(config.localServerPort, config.localServerHost, () => {
      server!.off("error", reject);
      resolve();
    });
  });

  const url = getLocalServerUrl();
  console.info("[local-server] listening on", url);
  warmCompressionCache().catch(console.error);
  await fsp.mkdir(localStoreRoot(), { recursive: true });
  await fsp.writeFile(path.join(localStoreRoot(), "server-url.txt"), url + "\n", {
    mode: 0o600
  });
}

export function stopLocalServer() {
  server?.close();
  server = undefined;
}

function parseCookies(header?: string) {
  const cookies: Record<string, string> = {};
  for (const part of (header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(
      part.slice(index + 1).trim()
    );
  }
  return cookies;
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function isAuthorized(req: http.IncomingMessage, token: string) {
  const cookie = parseCookies(req.headers.cookie)[COOKIE_NAME];
  return !!cookie && safeEqual(cookie, token);
}

/** Blocks cross-site WebSocket connections (CSWSH). */
function isSameOrigin(req: http.IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function handleHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  token: string
) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");

  // ?token=... exchanges the token for a cookie & strips it from the URL
  const queryToken = url.searchParams.get("token");
  if (queryToken !== null) {
    if (!safeEqual(queryToken, token)) {
      res.writeHead(401, { "Content-Type": "text/plain" }).end("Invalid token.");
      return;
    }
    url.searchParams.delete("token");
    res.writeHead(302, {
      "Set-Cookie": `${COOKIE_NAME}=${encodeURIComponent(
        token
      )}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
      Location: url.pathname + url.search + url.hash
    });
    res.end();
    return;
  }

  if (!isAuthorized(req, token)) {
    res
      .writeHead(401, { "Content-Type": "text/plain; charset=utf-8" })
      .end(
        "Notesnook local server: open the URL with ?token=<token> once.\n" +
          "The token is in local-store/server-url.txt inside the Notesnook data folder."
      );
    return;
  }

  const securityHeaders = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  };

  // The desktop build doesn't ship a web manifest; browsers need one to
  // install the app (e.g. "Add to Home Screen" on iOS).
  if (url.pathname === "/manifest.json") {
    res.writeHead(200, {
      ...securityHeaders,
      "Content-Type": MIME_TYPES.webmanifest,
      "Cache-Control": "no-cache"
    });
    // Home-screen apps on iOS don't share cookies with Safari, so the
    // installed app starts with the token (the manifest itself is only
    // served to clients that are already authorized).
    res.end(
      JSON.stringify({
        ...WEB_MANIFEST,
        start_url: `/?token=${encodeURIComponent(token)}`
      })
    );
    return;
  }

  if (isDevelopment()) {
    const response = await fetch(DEV_SERVER + url.pathname + url.search);
    const headers: Record<string, string> = { ...securityHeaders };
    response.headers.forEach((value, key) => {
      if (key !== "content-encoding" && key !== "content-length")
        headers[key] = value;
    });
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }

  const isIndex = !path.extname(url.pathname);
  const filePath = path.resolve(
    path.join(STATIC_ROOT, isIndex ? "index.html" : decodeURIComponent(url.pathname))
  );
  if (
    !filePath.startsWith(STATIC_ROOT + path.sep) ||
    !fs.existsSync(filePath) ||
    !fs.statSync(filePath).isFile()
  ) {
    res.writeHead(404).end();
    return;
  }

  const extension = path.extname(filePath).slice(1).toLowerCase();
  const headers: Record<string, string | number> = {
    ...securityHeaders,
    "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
    // Vite puts content hashes in everything under /assets, so those never
    // change: cache them forever and reloads only need index.html.
    "Cache-Control": isIndex
      ? "no-cache"
      : url.pathname.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=86400",
    Vary: "Accept-Encoding"
  };

  const encoding = COMPRESSIBLE.has(extension)
    ? pickEncoding(String(req.headers["accept-encoding"] || ""))
    : undefined;
  if (encoding) {
    const body = await getCompressed(filePath, encoding);
    headers["Content-Encoding"] = encoding;
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }

  res.writeHead(200, headers);
  if (req.method === "HEAD") res.end();
  else fs.createReadStream(filePath).pipe(res);
}

/*
 * The app is ~5 MB of JS. Nothing between here and the phone compresses it
 * (Tailscale Serve just proxies), so we do: brotli/gzip once per file, kept
 * in memory (the build is immutable while the app runs).
 */
const COMPRESSIBLE = new Set([
  "html",
  "js",
  "mjs",
  "css",
  "json",
  "webmanifest",
  "svg",
  "wasm",
  "txt",
  "map",
  "ttf"
]);
type Encoding = "br" | "gzip";
const compressedCache = new Map<string, Promise<Buffer>>();

function pickEncoding(header?: string): Encoding | undefined {
  if (!header) return;
  if (/\bbr\b/.test(header)) return "br";
  if (/\bgzip\b/.test(header)) return "gzip";
}

function getCompressed(filePath: string, encoding: Encoding) {
  const key = `${encoding}:${filePath}`;
  let cached = compressedCache.get(key);
  if (!cached) {
    cached = fsp.readFile(filePath).then(
      (data) =>
        new Promise<Buffer>((resolve, reject) => {
          const done = (error: Error | null, result: Buffer) =>
            error ? reject(error) : resolve(result);
          if (encoding === "br")
            zlib.brotliCompress(
              data,
              {
                params: {
                  [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
                  [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length
                }
              },
              done
            );
          else zlib.gzip(data, { level: 9 }, done);
        })
    );
    cached.catch(() => compressedCache.delete(key));
    compressedCache.set(key, cached);
  }
  return cached;
}

/** compress everything up front so even the very first load is fast */
async function warmCompressionCache() {
  if (isDevelopment()) return;
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (COMPRESSIBLE.has(path.extname(entry.name).slice(1).toLowerCase()))
        files.push(full);
    }
  };
  await walk(path.join(STATIC_ROOT, "assets")).catch(() => {});
  files.push(path.join(STATIC_ROOT, "index.html"));
  for (const file of files) {
    await getCompressed(file, "br").catch(() => {});
    await getCompressed(file, "gzip").catch(() => {});
  }
  console.info(`[local-server] precompressed ${files.length} files`);
}

const createCaller = t.createCallerFactory(router);

function resolveProcedure(caller: unknown, procedurePath: string) {
  let target: any = caller;
  for (const key of procedurePath.split(".")) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) return undefined;
    target = target?.[key];
  }
  return typeof target === "function" ? target : undefined;
}

/**
 * Remote clients (phones especially) lose their WebSocket all the time: iOS
 * suspends Safari as soon as you switch apps. A session therefore outlives
 * its socket: the client reconnects with the same session id, re-sends
 * whatever was pending and we answer from a cache of recent responses so no
 * request (e.g. an INSERT) is ever executed twice.
 */
type Session = {
  id: string;
  ctx: ClientContext;
  caller: ReturnType<typeof createCaller>;
  socket?: WebSocket;
  subscriptions: Map<number, Unsubscribable>;
  /** id -> encoded response, for replays after a reconnect */
  responses: Map<number, string>;
  inflight: Set<number>;
  expiryTimer?: ReturnType<typeof setTimeout>;
};

/** unique per server process; clients reload when it changes */
const SERVER_INSTANCE = randomUUID();
const SESSION_TTL = 30 * 60 * 1000;
/** a disconnected client holding a transaction blocks everyone else */
const SESSION_TTL_IN_TRANSACTION = 10 * 1000;
const MAX_CACHED_RESPONSES = 1000;
const SESSION_ID_REGEX = /^[A-Za-z0-9-]{8,64}$/;
const sessions = new Map<string, Session>();

function getSession(requestedId: string | null) {
  const id =
    requestedId && SESSION_ID_REGEX.test(requestedId)
      ? requestedId
      : randomUUID();
  let session = sessions.get(id);
  if (!session) {
    const ctx: ClientContext = { clientId: `remote:${id}`, remote: true };
    session = {
      id,
      ctx,
      caller: createCaller(ctx),
      subscriptions: new Map(),
      responses: new Map(),
      inflight: new Set()
    };
    sessions.set(id, session);
    console.info("[local-server] new session:", ctx.clientId);
  }
  clearTimeout(session.expiryTimer);
  return session;
}

function destroySession(session: Session) {
  console.info("[local-server] session expired:", session.ctx.clientId);
  for (const subscription of session.subscriptions.values())
    subscription.unsubscribe();
  session.subscriptions.clear();
  sessions.delete(session.id);
  disconnectSqliteClient(session.ctx.clientId).catch(console.error);
}

function respond(session: Session, id: number, message: Record<string, unknown>) {
  const encoded = encode({ id, ...message });
  session.responses.set(id, encoded);
  if (session.responses.size > MAX_CACHED_RESPONSES) {
    const oldest = session.responses.keys().next().value;
    if (oldest !== undefined) session.responses.delete(oldest);
  }
  sendRaw(session, encoded);
}

function sendRaw(session: Session, encoded: string) {
  const socket = session.socket;
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(encoded);
}

function handleConnection(ws: WebSocket, requestedSessionId: string | null) {
  const session = getSession(requestedSessionId);
  // a newer socket for the same session replaces the old one
  if (session.socket && session.socket !== ws) session.socket.close();
  session.socket = ws;
  console.info("[local-server] client connected:", session.ctx.clientId);

  ws.send(encode({ hello: { instance: SERVER_INSTANCE, session: session.id } }));

  ws.on("message", async (raw) => {
    let message: ClientMessage;
    try {
      message = decode<ClientMessage>(raw.toString());
    } catch {
      return;
    }
    const { id, method, path: procedurePath, input } = message;
    if (typeof id !== "number") return;

    if (method === "subscription.stop") {
      session.subscriptions.get(id)?.unsubscribe();
      session.subscriptions.delete(id);
      return;
    }

    // replay after reconnect: answer from cache / let the running call finish
    const cached = session.responses.get(id);
    if (cached) return sendRaw(session, cached);
    if (session.inflight.has(id) || session.subscriptions.has(id)) return;

    try {
      // Until the Electron window has moved its keys/session into the shared
      // stores, a browser would see an empty store and generate a NEW
      // database key. Never let that happen.
      if (getKVStore("local-fork").get("migratedFromBrowserStorage") !== true)
        throw new Error(
          "Open Notesnook on the desktop at least once before connecting from a browser."
        );

      if (!isAllowedForRemote(method, procedurePath)) {
        // Pretend it worked so the UI doesn't break; the call simply has no
        // effect on the host machine.
        if (method === "subscription") return;
        respond(session, id, { result: null });
        return;
      }

      const procedure = resolveProcedure(session.caller, procedurePath);
      if (!procedure) throw new Error(`No such procedure: ${procedurePath}`);

      if (method === "subscription") {
        const observable = (await procedure(input)) as Observable<unknown, unknown>;
        // events go to whatever socket the session has at that moment
        const subscription = observable.subscribe({
          next: (data) => sendRaw(session, encode({ id, data })),
          error: (error) => {
            session.subscriptions.delete(id);
            respond(session, id, { error: toError(error) });
          },
          complete: () => {
            session.subscriptions.delete(id);
            respond(session, id, { complete: true });
          }
        });
        session.subscriptions.set(id, subscription);
        return;
      }

      session.inflight.add(id);
      try {
        respond(session, id, { result: await procedure(input) });
      } finally {
        session.inflight.delete(id);
      }
    } catch (error) {
      respond(session, id, { error: toError(error) });
    }
  });

  ws.on("close", () => {
    if (session.socket !== ws) return;
    session.socket = undefined;
    console.info("[local-server] client disconnected:", session.ctx.clientId);
    clearTimeout(session.expiryTimer);
    const ttl = isInTransaction(session.ctx.clientId)
      ? SESSION_TTL_IN_TRANSACTION
      : SESSION_TTL;
    session.expiryTimer = setTimeout(() => destroySession(session), ttl);
  });
}

function toError(error: unknown) {
  if (error instanceof Error) return { message: error.message, name: error.name };
  return { message: String(error) };
}
