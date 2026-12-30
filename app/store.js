// Kleiner Datenspeicher im /data-Ordner: Scan-Cache, Einstellungen, reparierte Dateien, Protokoll.

import fs from "node:fs";
import path from "node:path";

export function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const scanFile = path.join(dataDir, "scan.json");
  const cfgFile = path.join(dataDir, "config.json");
  const logFile = path.join(dataDir, "aenderungen.log");
  const repairedDir = path.join(dataDir, "repaired");
  fs.mkdirSync(repairedDir, { recursive: true });
  const archiveDir = path.join(dataDir, "archiv");
  fs.mkdirSync(archiveDir, { recursive: true });

  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fallback;
    }
  };
  const writeJson = (file, value) => {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
    fs.renameSync(tmp, file);
  };

  let scan = readJson(scanFile, { version: 1, updatedAt: null, activities: {} });
  if (!scan.activities) scan.activities = {};
  let cfg = { hrMax: 0, markPrefix: "⚠ Datenfehler – " };
  Object.assign(cfg, readJson(cfgFile, {}));

  return {
    dataDir,
    repairedDir,
    archiveDir,
    get scan() {
      return scan;
    },
    saveScan() {
      scan.updatedAt = new Date().toISOString();
      writeJson(scanFile, scan);
    },
    get cfg() {
      return cfg;
    },
    saveCfg(patch) {
      cfg = { ...cfg, ...patch };
      writeJson(cfgFile, cfg);
      return cfg;
    },
    log(entry) {
      try {
        fs.appendFileSync(logFile, `${JSON.stringify({ zeit: new Date().toISOString(), ...entry })}\n`);
      } catch (e) {
        console.error("Protokoll konnte nicht geschrieben werden:", e.message);
      }
    },
    repairedPath(eventId) {
      return path.join(repairedDir, `repaired-${eventId}.fit`);
    },
  };
}