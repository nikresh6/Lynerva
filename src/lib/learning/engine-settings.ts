// The switches the production engine reads. They come only from the active registry
// entries, so an experimental or rejected entry can never reach a live prediction.
import { activeEntry, type Registry } from "./registry";
import { REGISTRY } from "./registry-data";

export type EngineSettings = { modelVersion: string; historyBlend: boolean; additiveGameContext: boolean; selfCalibration: boolean };

export function engineSettings(reg: Registry = REGISTRY): EngineSettings {
  const d = activeEntry(reg, "distribution").params ?? {};
  const c = activeEntry(reg, "context").params ?? {};
  const k = activeEntry(reg, "calibration").params ?? {};
  if (typeof d.modelVersion !== "string") throw new Error("The active distribution entry must name a model version.");
  return {
    modelVersion: d.modelVersion,
    historyBlend: d.historyBlend === true,
    additiveGameContext: c.additiveGameContext === true,
    selfCalibration: k.selfCalibration === true,
  };
}

/**
 * The registry entries that make up each model version, so a retired version can run as a shadow from
 * the same committed decisions (Phase 12 prospective comparison). Never used for published numbers.
 */
const VERSION_ENTRIES: Record<string, [distribution: string, context: string, calibration: string]> = {
  "hybrid-consensus-learning-v20": ["distribution-v20", "context-v20", "calibration-v20"],
  "hybrid-consensus-learning-v21": ["distribution-v21", "context-v21", "calibration-identity"],
};

export function settingsForVersion(version: string, reg: Registry = REGISTRY): EngineSettings {
  const ids = VERSION_ENTRIES[version];
  if (!ids) throw new Error(`No registry entries are mapped to model version ${version}.`);
  const [d, c, k] = ids.map((id) => {
    const entry = reg.entries.find((e) => e.id === id);
    if (!entry) throw new Error(`Registry entry ${id} is missing.`);
    return entry.params ?? {};
  });
  if (d.modelVersion !== version) throw new Error(`Registry entry ${ids[0]} does not name ${version}.`);
  return { modelVersion: version, historyBlend: d.historyBlend === true, additiveGameContext: c.additiveGameContext === true, selfCalibration: k.selfCalibration === true };
}
