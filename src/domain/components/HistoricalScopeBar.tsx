import React from 'react';
import { History, Loader2 } from 'lucide-react';
import { Button } from '../../components';

export interface HistoricalScopeBarProps {
  readonly scopeLabel: string;
  readonly loadedBatchCount: number;
  readonly totalBatchCount: number;
  readonly unloadedOlderBatchCount: number;
  readonly unloadedOlderMemberCount: number | null;
  readonly loadingHistory: boolean;
  readonly onLoadAllHistory: () => void;
  readonly className?: string;
}

/**
 * Always-visible historical scope indicator shared by `/resumen` and `/estadisticas`.
 * Displays loaded vs. total batches and provides a 1-click full-history expansion button.
 */
export const HistoricalScopeBar: React.FC<HistoricalScopeBarProps> = ({
  scopeLabel,
  loadedBatchCount,
  totalBatchCount,
  unloadedOlderBatchCount,
  unloadedOlderMemberCount,
  loadingHistory,
  onLoadAllHistory,
  className = ''
}) => {
  const hasUnloadedHistory = unloadedOlderBatchCount > 0;
  const unloadedSummary = hasUnloadedHistory
    ? `+${unloadedOlderBatchCount} lotes históricos${
        unloadedOlderMemberCount !== null ? ` (~${unloadedOlderMemberCount} registros)` : ''
      }`
    : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`px-4 py-2.5 rounded-xl border border-primary/15 bg-primary/5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs sm:text-sm ${className}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-neutral">
        <History className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
        <span>
          Mostrando <strong className="font-semibold">{scopeLabel}</strong> ({loadedBatchCount} de{' '}
          {totalBatchCount} lotes)
        </span>
        {unloadedSummary && (
          <span className="text-neutral/75 font-medium">• {unloadedSummary}</span>
        )}
      </div>

      {hasUnloadedHistory && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onLoadAllHistory}
          disabled={loadingHistory}
          icon={
            loadingHistory ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <History className="w-3.5 h-3.5" />
            )
          }
          className="shrink-0 self-start sm:self-auto whitespace-nowrap"
        >
          {loadingHistory ? 'Cargando histórico...' : 'Cargar todo el histórico'}
        </Button>
      )}
    </div>
  );
};
