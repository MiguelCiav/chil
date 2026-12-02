import type { Batch, BatchSummary } from '../src/types/batch';
import type { ScoutMember } from '../src/types/member';
import type { HierarchyLookup } from '../src/utils/memberHierarchy';

export declare const BATCH_SUMMARY_VERSION: 1;

export declare function deduplicateBatchMembersForBackfill(batchMembers: ScoutMember[]): {
  members: ScoutMember[];
  dedupedDuplicates: number;
};

export declare function computeBackfillBatchSummary(
  rawBatchMembers: ScoutMember[],
  batch: Batch | null | undefined,
  hierarchy?: HierarchyLookup
): {
  summary: BatchSummary;
  dedupedDuplicates: number;
};

export declare function parseBackfillCliArgs(argv: string[]): {
  apply: boolean;
  force: boolean;
  allUsers: boolean;
  uid: string;
};
