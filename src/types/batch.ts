import { ScoutUnit } from './member';

export type BatchUnitScope = 'mixed' | ScoutUnit;

export type BatchCodeMode = 'auto' | 'manual';

export const BATCH_SUMMARY_VERSION = 1 as const;

export interface BatchSummary {
  version: typeof BATCH_SUMMARY_VERSION;
  member_count: number;
  pending_count: number;
  eligible_count: number;
  region_keys: string[];
  district_keys: string[];
  group_keys: string[];
}

export interface Batch {
  id: number;
  comment?: string;
  region_id: number;
  district_id: number;
  group_id: number;
  unit_scope?: BatchUnitScope;
  recognition_type?: string;
  recognition_duration?: string;
  code_mode?: BatchCodeMode;
  created_at: string;
  updated_at?: string;
  user_id?: string;
  summary?: BatchSummary;
}

export interface BatchCreationParams {
  comment?: string;
  region_id: number;
  district_id: number;
  group_id: number;
  unit_scope?: BatchUnitScope;
  recognition_type: string;
  recognition_duration?: string;
  code_mode?: BatchCodeMode;
  user_id?: string;
}
