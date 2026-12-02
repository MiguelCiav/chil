import React, { useState } from 'react';
import { Download, History, Loader2 } from 'lucide-react';
import {
  Button,
  ErrorAlert,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader
} from '../../../components';

export interface FullHistoryExportModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly loadedRecordCount: number;
  readonly unloadedOlderBatchCount: number;
  readonly unloadedOlderMemberCount: number | null;
  readonly onlyRecentTwoYearsLoaded: boolean;
  readonly onExportLoaded: () => void;
  readonly onLoadAndExportAll: () => Promise<void>;
}

/**
 * Confirmation modal shown on `/resumen` when the user clicks "Exportar todo"
 * while older historical batches have not yet been loaded into memory.
 */
export const FullHistoryExportModal: React.FC<FullHistoryExportModalProps> = ({
  isOpen,
  onClose,
  loadedRecordCount,
  unloadedOlderBatchCount,
  unloadedOlderMemberCount,
  onlyRecentTwoYearsLoaded,
  onExportLoaded,
  onLoadAndExportAll
}) => {
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setError(null);
      setIsLoadingAll(false);
    }
  }

  const currentYear = new Date().getFullYear();
  const previousYear = currentYear - 1;

  const exportLoadedLabel = onlyRecentTwoYearsLoaded
    ? `Exportar ${previousYear}–${currentYear} (${loadedRecordCount} registros)`
    : `Exportar cargados (${loadedRecordCount} registros)`;

  const handleLoadAndExportAll = async () => {
    setError(null);
    setIsLoadingAll(true);
    try {
      await onLoadAndExportAll();
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'No se pudo cargar todo el histórico para exportar.'
      );
    } finally {
      setIsLoadingAll(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => !isLoadingAll && onClose()} className="max-w-lg">
      <ModalHeader onClose={() => !isLoadingAll && onClose()}>
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-primary/10 text-primary">
            <History className="w-5 h-5" />
          </div>
          <span>Exportar registros históricos</span>
        </div>
      </ModalHeader>

      <ModalBody className="space-y-4">
        {error && <ErrorAlert variant="compact" message={error} />}

        <p className="text-sm text-neutral leading-relaxed">
          Actualmente hay{' '}
          <strong>
            {unloadedOlderBatchCount} lotes históricos sin cargar
            {unloadedOlderMemberCount !== null
              ? ` (~${unloadedOlderMemberCount} registros)`
              : ''}
          </strong>
          . Elige si deseas exportar únicamente los registros ya cargados o descargar primero el
          histórico completo.
        </p>

        <div className="flex flex-col gap-2.5 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={onExportLoaded}
            disabled={isLoadingAll || loadedRecordCount === 0}
            icon={<Download className="w-4 h-4" />}
            fullWidth
          >
            {exportLoadedLabel}
          </Button>

          <Button
            type="button"
            variant="primary"
            onClick={() => {
              void handleLoadAndExportAll();
            }}
            disabled={isLoadingAll}
            icon={
              isLoadingAll ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <History className="w-4 h-4" />
              )
            }
            fullWidth
          >
            {isLoadingAll
              ? 'Cargando histórico...'
              : `Cargar y exportar todo el histórico (+${unloadedOlderBatchCount} lotes)`}
          </Button>
        </div>
      </ModalBody>

      <ModalFooter>
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          disabled={isLoadingAll}
        >
          Cancelar
        </Button>
      </ModalFooter>
    </Modal>
  );
};
