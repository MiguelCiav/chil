import type { Dispatch, SetStateAction } from 'react';
import { Row, useReactTable } from '@tanstack/react-table';
import { useNavigate } from 'react-router-dom';
import { Batch } from '../../types';
import type {
  BatchListCompletenessStatus,
  TerritorialToken
} from '../../utils/batchTerritorial';

export interface BatchRowData {
  id: number;
  batch: Batch;
  hasSummary: boolean;
  created_at: string;
  formattedDate: string;
  regionTokens: TerritorialToken[];
  districtTokens: TerritorialToken[];
  groupTokens: TerritorialToken[];
  completenessStatus: BatchListCompletenessStatus;
  completenessLabel: string;
  pendingCount: number;
  eligibleCount: number | null;
  recognitionName: string;
  recognitionType: string;
  memberCount: number | null;
}

export interface BatchActionsCellProps {
  row: Row<BatchRowData>;
  table: ReturnType<typeof useReactTable<BatchRowData>>;
  openActionMenuId: number | null;
  setOpenActionMenuId: Dispatch<SetStateAction<number | null>>;
  navigate: ReturnType<typeof useNavigate>;
  handleDownloadPDF: (batchId: number) => void;
  handleDeleteClick: (rowData: BatchRowData) => void;
  downloadingId: number | null;
}

export interface BatchListColumnsParams {
  openActionMenuId: number | null;
  setOpenActionMenuId: Dispatch<SetStateAction<number | null>>;
  navigate: ReturnType<typeof useNavigate>;
  handleDownloadPDF: (batchId: number) => void;
  handleDeleteClick: (rowData: BatchRowData) => void;
  downloadingId: number | null;
}
