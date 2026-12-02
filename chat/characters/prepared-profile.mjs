// Executes only the data returned by the reverified local character store.
const LIMIT = 16;
const audioTypes = new Set(['audio/wav', 'audio/mpeg', 'audio/ogg']);
const refuse = (code, message) => ({ ok: false, code, message });

export function createPreparedRun({ record, candidate }, aspectId) {
  const aspect = candidate.structured.prepared.find(item => item.id === aspectId);
  if (aspect?.definition !== 'authored:prepared-v1' || aspect.value.version !== '1.0.0') {
    return refuse('profile', 'Choose a supported prepared profile.');
  }
  const profile = aspect.value;
  const variables = profile.variables || [];
  const stateList = profile.states || [];
  const states = new Map(stateList.map(state => [state.id, state]));
  const resources = new Map(candidate.resources.map(resource => [resource.id, resource]));
  const declared = candidate.structured.media.flatMap(item => item.value.resources);
  const matches = (state, values) => (state.when || []).every(rule => values[rule.key] === rule.equals);
  let values, state, turn = 0, finished = false;

  function start(selections) {
    if (values) return refuse('started', 'This interaction has already started.');
    if (variables.some(variable => !variable.values.includes(selections[variable.key]))) {
      return refuse('choice', 'Choose a value for each declared variable.');
    }
    const chosen = Object.fromEntries(variables.map(variable => [variable.key, selections[variable.key]]));
    const initial = states.get(profile.initial);
    if (!initial) return refuse('profile', 'The profile has no starting state.');
    // A profile can offer a separate unconditional-input exit for an alternate choice.
    // Only a single matching, explicitly conditioned exit may be entered this way.
    const alternate = stateList.filter(item => item.generativeExit && !item.inputs?.length
      && item.when?.length && matches(item, chosen));
    if (!matches(initial, chosen) && alternate.length !== 1) {
      return refuse('condition', 'The starting state is unavailable for those choices.');
    }
    values = chosen;
    state = matches(initial, chosen) ? initial : alternate[0];
    return { ok: true };
  }

  function view() {
    return {
      variables,
      state: state?.id,
      inputs: state?.inputs || [],
      variants: (state?.variants || []).map(variant => variant.id),
      generative: state?.generativeExit === true,
      finished,
      turn
    };
  }

  function step({ input = '', variantId, expectedTurn, generate = false }) {
    if (!state || finished || expectedTurn !== turn) {
      return refuse('stale', 'That prepared turn is no longer available.');
    }
    const inputs = state.inputs || [];
    if (inputs.length ? !inputs.includes(input) : input !== '') {
      return refuse('input', 'That input is unavailable in this state.');
    }
    if (generate) {
      if (!state.generativeExit) return refuse('exit', 'This state does not offer a model reply.');
      finished = true;
      turn++;
      return { ok: true, kind: 'generative' };
    }
    const variant = (state.variants || []).find(item => item.id === variantId);
    if (!variant) return refuse('variant', 'Choose one of the offered variants.');
    const next = variant.next ? states.get(variant.next) : null;
    if (variant.next && (!next || !matches(next, values))) {
      return refuse('condition', 'The next state is unavailable for those choices.');
    }
    const media = [];
    for (const id of variant.assets || []) {
      const resource = resources.get(id);
      const declarations = declared.filter(item => item.asset === id);
      const required = resource?.required === true || declarations.some(item => item.required);
      const bytes = resource?.retained && audioTypes.has(resource.mediaType)
        ? candidate.resourceBytes(resource.sha256) : null;
      if (!bytes || bytes.byteLength !== resource.size) {
        if (required) return refuse('resource', 'A required resource is unavailable for this variant.');
        continue;
      }
      media.push(Object.freeze({
        individualId: record.individualId, speaker: record.preview.name, aspectId, variantId,
        resourceId: id, mediaType: resource.mediaType, sha256: resource.sha256, size: resource.size,
        author: declarations[0]?.author || '', license: declarations[0]?.license || '',
        text: variant.text || '', alt: declarations[0]?.alt || '', bytes
      }));
    }
    if (!variant.text && !media.length) return refuse('resource', 'This variant has no available text or media.');
    turn++;
    finished = !next || turn >= LIMIT;
    state = next;
    return { ok: true, kind: 'prepared', text: variant.text || '', media, limited: Boolean(next && turn >= LIMIT) };
  }

  return { ok: true, start, view, step };
}
