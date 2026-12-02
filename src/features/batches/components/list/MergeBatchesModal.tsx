import React, { useEffect, useMemo, useState } from 'react';
import { GitMerge, Calendar, Users, Award, MapPin, AlertTriangle, Loader2 } from 'lucide-react';
import { Modal, ModalHeader, ModalBody, ModalFooter } from '../../../../components/Modal';
import { Button } from '../../../../components/Button';
import { ErrorAlert } from '../../../../components/ErrorAlert';
import { Field } from '../../../../components/Field';
import { getBundledHierarchyData, getMembersByBatchIds, mergeBatches } from '../../api';
import { Batch, ScoutMember } from '../../types';
import {
  consolidateMergedGroupTokens,
  deriveBatchTerritorialProjection,
  type TerritorialToken
} from '../../utils/batchTerritorial';
import { deduplicateMergedMembers } from '../../utils/memberMerge';

export interface BatchMergeOption {
  id: number;
  batch: Batch;
  created_at: string;
  formattedDate: string;
  groupTokens: TerritorialToken[];
  groupName: string;
  recognitionName: string;
  memberCount: number | null;
}

export interface MergeBatchesModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedBatches: BatchMergeOption[];
  onMergeSuccess: (newBatch: Batch) => void;
  userId?: string;
}

export const MergeBatchesModal: React.FC<MergeBatchesModalProps> = ({
  isOpen,
  onClose,
  selectedBatches,
  onMergeSuccess,
  userId
}) => {
  const [newComment, setNewComment] = useState('');
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewMembersState, setPreviewMembersState] = useState<{
    key: string;
    byBatchId: Map<number, ScoutMember[]>;
  } | null>(null);
  const [previewRetryKey, setPreviewRetryKey] = useState(0);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  const selectedIdsKey = selectedBatches.map((b) => b.id).join(',');
  const fetchKey = isOpen && selectedIdsKey ? `${selectedIdsKey}:${previewRetryKey}` : '';

  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      setNewComment('');
      setError(null);
      setPreviewError(null);
      setPreviewMembersState(null);
    }
  }

  useEffect(() => {
    if (!fetchKey) {
      return;
    }

    const batchIds = selectedIdsKey
      .split(',')
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id));

    if (batchIds.length === 0) {
      return;
    }

    let cancelled = false;

    getMembersByBatchIds(batchIds, userId)
      .then((allMembers) => {
        if (cancelled) return;
        const grouped = new Map<number, ScoutMember[]>();
        for (const id of batchIds) {
          grouped.set(id, []);
        }
        for (const member of allMembers) {
          if (member.batch_id !== undefined && grouped.has(member.batch_id)) {
            grouped.get(member.batch_id)!.push(member);
          }
        }
        setPreviewError(null);
        setPreviewMembersState({ key: fetchKey, byBatchId: grouped });
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Error loading batch members for merge preview:', err);
        setPreviewError('No se pudieron cargar los miembros de los lotes seleccionados.');
        setPreviewMembersState(null);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchKey, selectedIdsKey, userId]);

  const previewMembersByBatchId =
    previewMembersState && previewMembersState.key === fetchKey
      ? previewMembersState.byBatchId
      : null;
  const loadingPreview = Boolean(fetchKey) && previewMembersByBatchId === null && previewError === null;

  const hierarchy = useMemo(() => getBundledHierarchyData(), []);

  const enrichedBatches = useMemo(() => {
    return selectedBatches.map((option) => {
      const fetchedMembers = previewMembersByBatchId?.get(option.id);
      if (!fetchedMembers) {
        return option;
      }
      const projection = deriveBatchTerritorialProjection(fetchedMembers, option.batch, hierarchy);
      return {
        ...option,
        memberCount: projection.memberCount,
        groupTokens: projection.groupTokens,
        groupName: consolidateMergedGroupTokens([projection.groupTokens])
      };
    });
  }, [selectedBatches, previewMembersByBatchId, hierarchy]);

  const mergePreview = useMemo(() => {
    if (!previewMembersByBatchId || selectedBatches.length === 0) {
      return null;
    }
    return deduplicateMergedMembers(
      selectedBatches.map((b) => ({
        batch: b.batch,
        members: previewMembersByBatchId.get(b.id) ?? []
      }))
    );
  }, [previewMembersByBatchId, selectedBatches]);

  const fallbackMemberTotal = useMemo(() => {
    if (selectedBatches.some((b) => b.memberCount === null)) {
      return null;
    }
    return selectedBatches.reduce((acc, b) => acc + (b.memberCount ?? 0), 0);
  }, [selectedBatches]);

  const totalUniqueMembers = mergePreview
    ? mergePreview.survivingMembers.length
    : fallbackMemberTotal;
  const duplicateCount = mergePreview?.duplicateCount ?? 0;
  const codeConflicts = mergePreview?.crossIdentityCodeConflicts ?? [];

  // Determine latest date among selected batches
  const latestBatch = [...enrichedBatches].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  )[0];
  const latestFormattedDate = latestBatch?.formattedDate ?? '-';

  // Group summary preview: consolidate all distinct resolved group tokens across selected batches
  const consolidatedGroupLabel =
    enrichedBatches.length > 0
      ? consolidateMergedGroupTokens(enrichedBatches.map((b) => b.groupTokens))
      : '-';

  // Recognition type preview
  const firstRecType = enrichedBatches[0]?.batch.recognition_type;
  const allSameRecType = enrichedBatches.every((b) => b.batch.recognition_type === firstRecType);
  const consolidatedRecLabel = allSameRecType
    ? (enrichedBatches[0]?.recognitionName || '-')
    : `${enrichedBatches[0]?.recognitionName || '-'} (combinado)`;

  const isSubmitDisabled =
    merging ||
    loadingPreview ||
    Boolean(previewError) ||
    !previewMembersByBatchId ||
    selectedBatches.length < 2;

  const handleMerge = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitDisabled) return;

    setMerging(true);
    setError(null);

    try {
      const batchIds = selectedBatches.map((b) => b.id);
      const merged = await mergeBatches(
        {
          batchIds,
          newComment: newComment.trim(),
          user_id: userId
        },
        userId
      );
      onMergeSuccess(merged);
    } catch (err) {
      console.error('Error al fusionar lotes:', err);
      const message = err instanceof Error ? err.message : 'Error inesperado al fusionar los lotes';
      setError(message);
    } finally {
      setMerging(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => !merging && onClose()} className="max-w-xl">
      <form onSubmit={handleMerge} className="flex flex-col flex-1 overflow-hidden min-h-0">
        <ModalHeader onClose={() => !merging && onClose()}>
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-primary/10 text-primary">
              <GitMerge className="w-5 h-5" />
            </div>
            <span>Fusionar Lotes Seleccionados</span>
          </div>
        </ModalHeader>

        <ModalBody className="space-y-4">
          {error && <ErrorAlert variant="compact" message={error} />}
          {previewError && (
            <ErrorAlert
              variant="inline"
              message={previewError}
              onRetry={() => {
                setPreviewError(null);
                setPreviewRetryKey((prev) => prev + 1);
              }}
            />
          )}

          {/* Description */}
          <p className="text-xs text-neutral/75">
            Se consolidarán los registros de los <strong className="text-neutral">{enrichedBatches.length}</strong> lotes seleccionados en un único nuevo lote. Los lotes originales serán reemplazados y los miembros reasignados conservando sus datos de grupo.
          </p>

          {/* Selected Batches List */}
          <div>
            <span className="block uppercase text-xs font-bold mb-2 tracking-wide text-neutral">
              Lotes a fusionar ({enrichedBatches.length})
            </span>
            <div className="border border-gray-200 rounded-xl divide-y divide-gray-100 max-h-48 overflow-y-auto bg-gray-50/50">
              {enrichedBatches.map((b) => (
                <div key={b.id} className="p-3 flex items-center justify-between text-xs hover:bg-white transition-colors">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-neutral">Lote #{b.id}</span>
                      {b.batch.comment && (
                        <span className="text-neutral/75 italic truncate max-w-[180px]">
                          &ldquo;{b.batch.comment}&rdquo;
                        </span>
                      )}
                    </div>
                    <div className="text-neutral/75 flex items-center gap-2">
                      <span>{b.groupName}</span>
                      <span>•</span>
                      <span>{b.formattedDate}</span>
                    </div>
                  </div>
                  <div className="text-right flex-shrink-0 space-y-0.5">
                    <span className="inline-block px-2 py-0.5 rounded-full bg-primary/10 text-primary font-semibold text-xs">
                      {b.memberCount === null
                        ? '—'
                        : `${b.memberCount} ${b.memberCount === 1 ? 'miembro' : 'miembros'}`}
                    </span>
                    <div className="text-xs text-neutral/75 truncate max-w-[120px]">
                      {b.recognitionName}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Merged Batch Preview Summary */}
          <div className="bg-primary/5 border border-primary/20 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="block text-xs font-bold text-neutral uppercase tracking-wide">
                Vista previa del nuevo lote consolidado
              </span>
              {loadingPreview && (
                <span className="inline-flex items-center gap-1.5 text-xs text-primary font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Cargando miembros...
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1 text-neutral/75 text-xs">
                  <Calendar className="w-3.5 h-3.5 text-primary" />
                  <span>Fecha (más reciente)</span>
                </div>
                <div className="font-bold text-neutral">{latestFormattedDate}</div>
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center gap-1 text-neutral/75 text-xs">
                  <Users className="w-3.5 h-3.5 text-primary" />
                  <span>Total miembros</span>
                </div>
                <div className="font-bold text-neutral">
                  {loadingPreview
                    ? 'Calculando...'
                    : totalUniqueMembers === null
                      ? '—'
                      : `${totalUniqueMembers} ${totalUniqueMembers === 1 ? 'miembro único' : 'miembros únicos'}`}
                </div>
                {!loadingPreview && duplicateCount > 0 && (
                  <div className="text-[11px] text-primary font-medium">
                    ({duplicateCount} {duplicateCount === 1 ? 'duplicado consolidado' : 'duplicados consolidados'})
                  </div>
                )}
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center gap-1 text-neutral/75 text-xs">
                  <MapPin className="w-3.5 h-3.5 text-primary" />
                  <span>Grupo</span>
                </div>
                <div className="font-bold text-neutral truncate" title={consolidatedGroupLabel}>
                  {consolidatedGroupLabel}
                </div>
              </div>
              <div className="space-y-0.5">
                <div className="flex items-center gap-1 text-neutral/75 text-xs">
                  <Award className="w-3.5 h-3.5 text-primary" />
                  <span>Reconocimiento</span>
                </div>
                <div className="font-bold text-neutral truncate" title={consolidatedRecLabel}>
                  {consolidatedRecLabel}
                </div>
              </div>
            </div>
          </div>

          {!loadingPreview && codeConflicts.length > 0 && (
            <div
              role="alert"
              className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-1.5"
            >
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Advertencia: {codeConflicts.length}{' '}
                  {codeConflicts.length === 1
                    ? 'código manual repetido'
                    : 'códigos manuales repetidos'}{' '}
                  entre miembros distintos
                </span>
              </div>
              <p className="text-amber-800">
                La fusión conservará ambos miembros sin borrar a nadie. Códigos repetidos:{' '}
                <span className="font-mono font-semibold">
                  {codeConflicts.map((c) => c.code).join(', ')}
                </span>
                .
              </p>
            </div>
          )}

          {/* New Comment Field */}
          <div>
            <Field
              id="merged-comment-input"
              label="Nuevo comentario para el lote fusionado"
              multiline
              rows={3}
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              placeholder="Ej.: Lote fusionado correspondiente a las actividades conjuntas de distrito..."
              disabled={merging}
            />
            <p className="text-xs text-neutral/75 mt-1">
              Opcional. Este comentario identificará al nuevo lote consolidado.
            </p>
          </div>
        </ModalBody>

        <ModalFooter>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={merging}
          >
            Cancelar
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={isSubmitDisabled}
            icon={<GitMerge className="w-4 h-4" />}
          >
            {merging ? 'Fusionando lotes...' : 'Fusionar lotes'}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
};

export default MergeBatchesModal;
