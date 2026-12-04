import type { MarrowEvent } from 'marrow-core';
import { getWorkout } from '../movements/registry';

export const SHALLOW_RULE_ID = 'shallow-depth';

interface DepthRule {
  metric: string;
  /** A rep whose minimum is above this bound is shallow. */
  bound: number;
  message: string;
}

/**
 * The depth rule of a workout, read from its spec so the bound and message cannot drift from the
 * JSON. Only workouts with a `shallow-depth` rule and a `rom` entry sampled on `rep` for the same
 * metric have one (the squat and the push-up).
 */
export function depthRuleFor(workoutId: string): DepthRule | null {
  const spec = getWorkout(workoutId)?.spec;
  const rule = spec?.formRules?.find((r) => r.id === SHALLOW_RULE_ID);
  if (!spec || !rule || rule.max === undefined) return null;
  const sampled = (spec.rom ?? []).some((r) => r.metric === rule.metric && r.sampleOn === 'rep');
  return sampled ? { metric: rule.metric, bound: rule.max, message: rule.message } : null;
}

export interface DepthChecker {
  /** The event itself (core `shallow-depth` warnings are dropped), followed by a `shallow-depth` warning when one is due. */
  push(event: MarrowEvent): MarrowEvent[];
}

/**
 * Incremental form of `withDepthWarnings`, for live sessions. Depth is judged by the rep minimum only:
 * at each `rom:sample` of the depth metric sampled on `rep` whose `min` is above the bound, one
 * `shallow-depth` warning is added. The core's own `shallow-depth` warnings are dropped, because the
 * core rule fires whenever the angle stays above the bound inside the bottom band (for example during a
 * slow stand-up from a deep rep) and latches across consecutive shallow reps.
 */
export function createDepthChecker(workoutId: string): DepthChecker {
  const rule = depthRuleFor(workoutId);

  return {
    push(event) {
      if (!rule) return [event];
      if (event.type === 'form:warning' && event.ruleId === SHALLOW_RULE_ID) return [];
      if (event.type === 'rom:sample' && event.metric === rule.metric && event.trigger === 'rep' && event.min > rule.bound) {
        const synthetic: MarrowEvent = {
          type: 'form:warning',
          t: event.t,
          ruleId: SHALLOW_RULE_ID,
          message: rule.message,
          value: event.min,
        };
        return [event, synthetic];
      }
      return [event];
    },
  };
}

/** Replace the core's `shallow-depth` warnings with one per shallow rep (see `createDepthChecker`). */
export function withDepthWarnings(events: readonly MarrowEvent[], workoutId: string): MarrowEvent[] {
  const checker = createDepthChecker(workoutId);
  return events.flatMap((e) => checker.push(e));
}
