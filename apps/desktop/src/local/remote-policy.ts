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
 * What remote (browser) clients are allowed to call. Everything that would
 * act on the host machine (window controls, updater, restarting the app,
 * opening paths, native menus, backups written to disk, changing system
 * settings...) is NOT allowed. Disallowed calls are silently ignored.
 */
const ALLOWED: Record<"query" | "mutation" | "subscription", string[]> = {
  query: [
    "compress.*",
    "safeStorage.*",
    "kv.*",
    "files.*",
    "syncEvents.*",
    "bridge.ready",
    "sqlite.isReady",
    "spellChecker.isEnabled",
    "spellChecker.languages",
    "spellChecker.enabledLanguages",
    "spellChecker.words",
    "integration.isFlatpak",
    "integration.isSnap",
    "integration.isPortable",
    "integration.zoomFactor",
    "integration.customDns",
    "integration.proxyRules",
    "integration.privacyMode",
    "integration.desktopIntegration",
    "integration.backupDirectory",
    "window.maximized",
    "window.fullscreen",
    "updater.autoUpdates",
    "updater.releaseTrack"
  ],
  mutation: ["sqlite.*", "kv.*", "files.*", "syncEvents.publish"],
  subscription: ["syncEvents.onChanges", "bridge.onOpenLink"]
};

export function isAllowedForRemote(method: string, procedurePath: string) {
  const rules = ALLOWED[method as keyof typeof ALLOWED];
  if (!rules) return false;
  return rules.some((rule) =>
    rule.endsWith(".*")
      ? procedurePath.startsWith(rule.slice(0, -1)) &&
        !procedurePath.slice(rule.length - 1).includes(".")
      : rule === procedurePath
  );
}
