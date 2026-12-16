/** Neutral authoring uses the canonical wire schema so existing receivers open its exports. */
import {CONTENT_SCHEMA} from '../src/core/content-schema.mjs';
import {createContentEngine} from '../src/core/content-engine.mjs';
import {createBundleEngine} from '../src/core/bundle-engine.mjs';
import {createProjectionKit} from '../src/core/projection-kit.mjs';
import {createPLCProjection} from '../src/core/plc-projection.mjs';
import {createAuthoredEngine} from '../authored-profiles/authored-engine.mjs';
import {DEFINITIONS} from '../authored-profiles/definitions.mjs';

const content = createContentEngine(CONTENT_SCHEMA);
const bundles = createBundleEngine(content);
const {LIMITS, parseDefinitions, loadRegistry, validateAuthored, exportAuthored, openAuthored} =
  createAuthoredEngine({content, bundles});
const {projectPLCPreset} = createPLCProjection(createProjectionKit(content.validateContent));

export {LIMITS, DEFINITIONS, parseDefinitions, loadRegistry, validateAuthored, exportAuthored, openAuthored, projectPLCPreset};
