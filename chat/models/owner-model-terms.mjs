// Bind a person's acknowledgement to the selected descriptor, including its exact terms and bytes.
export async function ownerModelTermsKey(descriptor) {
  const { resource, rights, artifacts } = descriptor;
  const pin = JSON.stringify([
    resource.id,
    resource.revision,
    artifacts.map(({ name, bytes, sha256 }) => [name, bytes, sha256]),
    rights.licence,
    rights.ownerUrl,
    rights.redistribution,
    rights.gated,
    rights.acceptance?.required,
    rights.acceptance?.termsUrl,
    rights.acceptance?.summaryText,
    rights.useRestrictions,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pin));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
