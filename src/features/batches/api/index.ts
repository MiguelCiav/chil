export * from './recognitionMetadata';
export * from './hierarchyApi';
export * from './scraperApi';
export * from './batchesCrud';
export * from './membersCrud';
export * from './batchReports';
export * from '../utils/codeGenerator';

import type { ScoutMember } from '../types';
import { getAllBatches } from './batchesCrud';
import { getMembersByBatchIds } from './membersCrud';

/**
 * Backward-compatible wrapper above batchesCrud and membersCrud sharing the unified per-batch cache.
 */
export async function getAllMembers(userId?: string): Promise<ScoutMember[]> {
  const batches = await getAllBatches(userId);
  if (batches.length === 0) return [];
  return getMembersByBatchIds(
    batches.map((b) => b.id),
    userId
  );
}
