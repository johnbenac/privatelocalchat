// The rich character store and saved presets share the durable single-key write protocol.
import { createSingleKeyWriteScope } from '../vault/single-key-write-scope.mjs';

export function createCharacterWriteScope(options) {
  return createSingleKeyWriteScope({ feature: 'plc-characters', ...options });
}
