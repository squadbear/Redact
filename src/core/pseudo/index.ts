// Pseudonymization — public API.

import type { ResolvedEntity } from "../resolve/cluster.ts";
import type { Entity } from "../types.ts";
import type { PseudonymRegistry } from "./surrogates.ts";

export {
  type ApplyMention,
  type ApplyResult,
  applyPolicy,
  applyReplacements,
  fixPreposition,
  type Replacement,
} from "./apply.ts";
export * as checksums from "./checksums.ts";
export {
  actionFor,
  amountFactor,
  DEFAULT_SETTINGS,
  dateShiftDays,
  type LabelAction,
  labelText,
  makeSettings,
  NO_SURROGATE,
  type PolicyEntity,
  type PseudoSettings,
  redactText,
  renderReplacement,
  stripRemovedSettings,
} from "./policy.ts";
export {
  type PseudonymOptions,
  PseudonymRegistry,
  type RegistryState,
  renderIdLike,
  renderPhone,
  type Surrogate,
  type SurrogateSubject,
} from "./surrogates.ts";

/**
 * Shared-domain Entity (src/core/types.ts) for a resolved entity. Keeps a user-locked pseudonym; otherwise the
 * registry's deterministic one. Extra resolver fields (index, key, person, docIds...) travel alongside.
 */
export function toEntity(
  projectId: string,
  e: ResolvedEntity,
  registry: PseudonymRegistry,
  prev?: Entity,
): Entity & ResolvedEntity {
  if (prev?.pseudonymLocked) registry.lock(e.id, prev.pseudonym);
  return {
    ...e,
    projectId,
    pseudonym: prev?.pseudonymLocked ? prev.pseudonym : registry.pseudonym(e),
    pseudonymLocked: prev?.pseudonymLocked,
    ignored: prev?.ignored,
  };
}
