import { createCatalog } from "../../runtime/providers/catalog-core.mjs";
import { normalizeSources } from "../../runtime/providers/sources-core.mjs";
import { isRelativeModelPath, personalSource, runtimeSources } from "./personal-sources.mjs";
import { privateGgufCatalogOptions } from "./private-model-profile.mjs";
import { ownerModelTermsKey } from "./owner-model-terms.mjs";

function refuse(code, message) {
  throw Object.assign(new Error(message), { code });
}

export async function ownerModelInstallOptions(manifest, {
  source, posture, route, acceptedTerms, runtime, origin,
}) {
  const selected = personalSource(source);
  if (posture.mode === "curated" && !posture.approve(selected.base)) {
    refuse("source-not-approved", "This model source is not approved on this page.");
  }
  if (!selected.credential) {
    refuse("credential-unavailable", "Choose an owner source that uses an endpoint credential.");
  }
  if (!isRelativeModelPath(route)) {
    refuse("source-artifact-invalid", "Select an artifact path inside the model source.");
  }
  if (!acceptedTerms || acceptedTerms !== await ownerModelTermsKey(manifest.descriptor)) {
    refuse("model-terms-acceptance-required", "Accept the selected model owner's terms before installation.");
  }
  const catalogue = createCatalog(privateGgufCatalogOptions(manifest, { runtime, origin }));
  const { sources } = catalogue.resolveSources();
  const [file] = catalogue.tierFiles(catalogue.defaultTier, sources);
  return {
    files: [{ ...file, rel: route }],
    runtimeDir: sources.libBase,
    verifyHash: true,
    deep: true,
    sourceList: normalizeSources(runtimeSources([selected])),
    fallback: false,
  };
}
