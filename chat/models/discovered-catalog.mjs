// The shipped model catalogue (runtime/providers/catalog.mjs `legacyCatalog()`) is a hand-built object, not one made by `createCatalog`, so it cannot make the one-entry catalogue a running
// model host asks for when a tier is added (`host.addTier`, model-runtime 1.17.0: `catalog.deriveEntry(key, entry)`). This is the one adapter that gives it that: the entry is made with
// `createCatalog` from the same model source and the same wllama build as the shipped tiers. It changes no shipped tier and names no model; every added tier is data (chat/models/discovery.mjs
// `languageEntry`). The host passes the shipped catalogue's own source list, which has no single root, so the entry carries its base. The host keeps an added tier to itself, so the shipped catalogue is never touched.
import { createCatalog } from "../../runtime/providers/catalog-core.mjs";
import { LEGACY_WLLAMA_BUILD_ID } from "../../runtime/providers/catalog-tiers.mjs";
import { appConfig } from "../../runtime/providers/app-config.mjs";

export function withDeriveEntry(catalog, { root = appConfig().modelRoot(), buildId = LEGACY_WLLAMA_BUILD_ID } = {}) {
  if (typeof catalog.deriveEntry === "function") return catalog;
  const sources = { root, libBase: root, label: "Listed by the model source" };
  return Object.freeze({
    ...catalog,
    deriveEntry: (key, entry) => createCatalog({ id: key, entries: { [key]: { ...entry, base: entry.base ?? root } }, order: [key], defaultTier: key, sources, loadOptions: { buildId } }),
  });
}
