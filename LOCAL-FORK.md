# Notesnook — fork local y privado

Fork de Notesnook pensado para uso **100 % local**: sin cuentas, sin
sincronización en la nube y sin ninguna petición a servidores externos.
La app de escritorio (Electron) sirve además su propia interfaz web, que puedes
abrir desde otros dispositivos (por ejemplo, a través de Tailscale) usando
**la misma base de datos** que la app de escritorio.

## Cómo funciona

```
 navegador (móvil, otro PC)                 Electron (tu PC)
 ┌──────────────────────┐   WebSocket   ┌──────────────────────────────────────┐
 │ interfaz web (React) │ ────────────▶ │ servidor local 127.0.0.1:7373        │
 └──────────────────────┘   + token     │   └─ misma API tRPC que usa la UI    │
                                        │ proceso principal                    │
 ventana de Electron ───── IPC ───────▶ │   ├─ notesnook.sql (SQLite cifrado)  │
                                        │   ├─ local-store/kv (claves, sesión) │
                                        │   └─ local-store/files (adjuntos)    │
                                        └──────────────────────────────────────┘
```

- Todos los clientes (la ventana de Electron y cualquier número de navegadores)
  comparten la misma conexión SQLite. El proceso principal impide que las
  transacciones de clientes distintos se mezclen.
- Las claves, la sesión y los adjuntos, que en la versión oficial viven en el
  IndexedDB/OPFS de la ventana, pasan a `~/.config/Notesnook/local-store/`
  (archivos con permisos 0600). Así todos los clientes los comparten.
- Cuando un cliente modifica algo, los demás reciben un aviso (solo colección
  e ids, nunca contenido) y refrescan listas y editores abiertos en tiempo real.
- **Migración automática:** la primera vez que abres el fork en escritorio, se
  copian la clave de la base de datos, los ajustes y los adjuntos desde el
  almacenamiento del navegador de Electron. El original no se toca. Hasta que
  esto ocurre, el servidor rechaza a los navegadores.

## Seguridad

- El servidor solo escucha en `127.0.0.1`. Para acceder desde fuera usa
  `tailscale serve`, que añade HTTPS y lo limita a tu tailnet.
- Hace falta un token: se abre una vez `https://…/?token=XXXX` y queda guardado
  en una cookie `HttpOnly`/`SameSite=Strict`.
- Las conexiones WebSocket de otros orígenes se rechazan.
- Los navegadores remotos **no** pueden ejecutar acciones sobre el PC anfitrión
  (controles de ventana, reiniciar, abrir rutas, actualizar, copias de seguridad
  en disco, menús nativos…). La lista blanca está en
  `apps/desktop/src/local/remote-policy.ts`.
- 100 % local: Electron cancela cualquier petición que no sea local
  (`apps/desktop/src/local/network.ts`) y el servidor envía una CSP
  `connect-src 'self'`. Las imágenes remotas incrustadas en notas tampoco se
  cargan.

## Configuración

En `~/.config/Notesnook/config.json`:

| clave                | por defecto | descripción                                     |
| -------------------- | ----------- | ----------------------------------------------- |
| `localServerEnabled` | `true`      | activa o desactiva el servidor                  |
| `localServerHost`    | `127.0.0.1` | interfaz de escucha (no la cambies si usas Tailscale) |
| `localServerPort`    | `7373`      | puerto                                          |
| `localServerToken`   | (generado)  | token de acceso; bórralo para generar uno nuevo |

La URL con el token se guarda en `~/.config/Notesnook/local-store/server-url.txt`.

## Compilar

```bash
npm install
node scripts/execute.mjs @notesnook/web:build:desktop   # paquetes + web
cd apps/desktop
node scripts/build.mjs                                   # copia web, bundle, tsc
npx electron-builder install-app-deps                    # SQLite nativo para Electron
npx electron-builder --dir --x64 --config=electron-builder.config.js
./output/linux-unpacked/notesnook
```

> Con Node ≥ 23, `npm install` puede dejar Electron sin extraer
> (`node_modules/electron/dist` solo contiene `locales`). En ese caso,
> descomprime a mano el zip de `~/.cache/electron/…/electron-v37.*.zip` en
> `apps/desktop/node_modules/electron/dist` y escribe `electron` en
> `node_modules/electron/path.txt`.

## Acceso por Tailscale

```bash
tailscale serve --bg 7373
# → https://<tu-maquina>.<tailnet>.ts.net/
```

Abre una vez `https://<tu-maquina>.<tailnet>.ts.net/?token=<token>` en el
otro dispositivo.

## Archivos principales

- `apps/desktop/src/local/` — servidor, códec, política remota, bloqueo de red
- `apps/desktop/src/api/{kv,files,sync-events,trpc}.ts` — almacenes compartidos y relé de cambios
- `apps/desktop/src/api/sqlite-kysely.ts` — base de datos compartida entre clientes
- `apps/web/src/common/local-server/` — enlace WebSocket, migración, relé de cambios
- `apps/web/src/interfaces/desktop-stores.ts` — almacenes clave-valor y de archivos sobre la API de escritorio
