// Extension loading. An extension is plain JavaScript that receives the `Eventide` API object and registers
// new object types, movements, conditions, actions or expressions. See docs/EXTENSIONS.md.
import { registry, SYSTEM_TARGETS } from './registry.js';
import * as util from './util.js';
import { drawText, drawShape, drawCounter, fontString } from './objects.js';

export const API_VERSION = 1;

export function makeExtensionApi(reg = registry) {
  return {
    apiVersion: API_VERSION,
    registerObjectType: (d) => reg.registerObjectType(d),
    registerMovement: (d) => reg.registerMovement(d),
    registerCondition: (d) => reg.registerCondition(d),
    registerAction: (d) => reg.registerAction(d),
    registerExpression: (d) => reg.registerExpression(d),
    systemTargets: SYSTEM_TARGETS.map((t) => t.id),
    util: { ...util },
    draw: { drawText, drawShape, drawCounter, fontString },
  };
}

/** Run every enabled extension in the project. Returns a list of { name, ok, error }. */
export function loadExtensions(project, log = () => {}, reg = registry) {
  const results = [];
  const api = makeExtensionApi(reg);
  for (const ext of project.extensions || []) {
    if (ext.enabled === false) continue;
    try {
      // eslint-disable-next-line no-new-func
      new Function('Eventide', `"use strict";\n${ext.code}`)(api);
      results.push({ name: ext.name, ok: true });
    } catch (e) {
      log('error', `Extension "${ext.name}": ${e.message}`);
      results.push({ name: ext.name, ok: false, error: e.message });
    }
  }
  return results;
}
