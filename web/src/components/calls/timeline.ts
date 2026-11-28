import type { Compaction, ForkInfo, Invocation, RevertEvent } from '../../types/telemetry';

export type TimelineItem =
  | { kind: 'inv'; inv: Invocation }
  | { kind: 'compact'; compact: Compaction }
  | { kind: 'revert'; revert: RevertEvent }
  | { kind: 'fork'; fork: ForkInfo };

function isInvBeforeCompact(inv: Invocation, cmp: Compaction): boolean {
  if (inv.stepIdx !== null && Number.isFinite(inv.stepIdx)) {
    return inv.stepIdx < cmp.stepIdx;
  }
  if (cmp.afterGmIdx !== null && Number.isFinite(cmp.afterGmIdx)) {
    return inv.idx < cmp.afterGmIdx;
  }
  if (inv.timestampMs > 0 && cmp.timestampMs > 0 && inv.timestampMs !== cmp.timestampMs) {
    return inv.timestampMs < cmp.timestampMs;
  }
  return true;
}

function getItemOrderStep(item: TimelineItem): number {
  if (item.kind === 'inv') {
    if (item.inv.stepIdx !== null && Number.isFinite(item.inv.stepIdx)) return item.inv.stepIdx;
    return item.inv.idx * 2;
  }
  if (item.kind === 'compact') return item.compact.stepIdx;
  if (item.kind === 'revert') return item.revert.stepIdx + 0.5;
  return item.fork.forkStepIndex + 0.4;
}

export function buildTimelineDesc(
  invocations: Invocation[],
  compactions: Compaction[],
  reverts: RevertEvent[] = [],
  forkInfo: ForkInfo | null = null,
): TimelineItem[] {
  const merged: TimelineItem[] = [];
  let i = 0;
  let j = 0;

  while (i < invocations.length && j < compactions.length) {
    if (isInvBeforeCompact(invocations[i], compactions[j])) {
      merged.push({ kind: 'inv', inv: invocations[i++] });
    } else {
      merged.push({ kind: 'compact', compact: compactions[j++] });
    }
  }
  while (i < invocations.length) {
    merged.push({ kind: 'inv', inv: invocations[i++] });
  }
  while (j < compactions.length) {
    merged.push({ kind: 'compact', compact: compactions[j++] });
  }

  // Insert in-conversation revert markers right after their stepIdx (before afterGmIdx)
  if (reverts.length > 0) {
    for (const rv of reverts) {
      let insertAt = merged.length;
      let matched = false;
      if (rv.afterGmIdx != null && Number.isFinite(rv.afterGmIdx)) {
        const pos = merged.findIndex((it) => it.kind === 'inv' && it.inv.idx === rv.afterGmIdx);
        if (pos >= 0) {
          insertAt = pos;
          matched = true;
        }
      }
      if (!matched) {
        const targetStep = rv.stepIdx + 0.5;
        const pos = merged.findIndex((it) => getItemOrderStep(it) > targetStep);
        if (pos >= 0) insertAt = pos;
      }
      merged.splice(insertAt, 0, { kind: 'revert', revert: rv });
    }
  }

  // Insert Side fork boundary divider right before the first own (non-inherited) call
  if (forkInfo && forkInfo.inheritedCalls > 0) {
    const firstOwnPos = merged.findIndex((it) => (
      (it.kind === 'inv' && !it.inv.isInherited)
      || (it.kind === 'compact' && it.compact.stepIdx > forkInfo.forkStepIndex)
    ));
    const insertAt = firstOwnPos >= 0 ? firstOwnPos : merged.length;
    merged.splice(insertAt, 0, { kind: 'fork', fork: forkInfo });
  }

  merged.reverse();
  return merged;
}
