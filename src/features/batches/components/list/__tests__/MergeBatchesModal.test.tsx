import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MergeBatchesModal, BatchMergeOption } from '../MergeBatchesModal';
import * as api from '../../../api';
import { Batch, ScoutMember } from '../../../types';

vi.mock('../../../api', () => ({
  mergeBatches: vi.fn(),
  getMembersByBatchIds: vi.fn(),
  getBundledHierarchyData: vi.fn(() => ({
    regions: [{ id: 1, name: 'Región Capital' }],
    districts: [{ id: 10, name: 'Distrito Sucre', region_id: 1 }],
    groups: [
      { id: 100, name: 'Grupo San Luis', district_id: 10 },
      { id: 1, name: 'Grupo 1', district_id: 10 },
      { id: 2, name: 'Grupo 2', district_id: 10 }
    ]
  }))
}));

function makeMember(batchId: number, idx: number, overrides: Partial<ScoutMember> = {}): ScoutMember {
  return {
    identity: `V-${batchId}${idx}`,
    first_names: `Nombre ${idx}`,
    last_names: `Apellido ${idx}`,
    birth_date: '2005-01-01',
    member_type: 'young',
    status: 'active',
    batch_id: batchId,
    group_id: 100,
    ...overrides
  };
}

describe('MergeBatchesModal component', () => {
  const mockBatches: BatchMergeOption[] = [
    {
      id: 101,
      batch: {
        id: 101,
        comment: 'Lote Scouts 1',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-08-01T10:00:00.000Z'
      },
      created_at: '2026-08-01T10:00:00.000Z',
      formattedDate: '01 ago. 2026',
      groupTokens: [{ kind: 'id', key: 'id:100', id: 100, label: 'Grupo San Luis' }],
      groupName: 'Grupo San Luis',
      recognitionName: 'Insignia de Madera',
      memberCount: 3
    },
    {
      id: 102,
      batch: {
        id: 102,
        comment: 'Lote Scouts 2',
        region_id: 1,
        district_id: 10,
        group_id: 100,
        recognition_type: 'sct-wood-badge',
        created_at: '2026-08-15T15:00:00.000Z'
      },
      created_at: '2026-08-15T15:00:00.000Z',
      formattedDate: '15 ago. 2026',
      groupTokens: [{ kind: 'id', key: 'id:100', id: 100, label: 'Grupo San Luis' }],
      groupName: 'Grupo San Luis',
      recognitionName: 'Insignia de Madera',
      memberCount: 5
    }
  ];

  const defaultFetchedMembers: ScoutMember[] = [
    makeMember(101, 1),
    makeMember(101, 2),
    makeMember(101, 3),
    makeMember(102, 1),
    makeMember(102, 2),
    makeMember(102, 3),
    makeMember(102, 4),
    makeMember(102, 5)
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getMembersByBatchIds).mockResolvedValue(defaultFetchedMembers);
  });

  it('lazily loads selected batch members on open, disables submit while loading, and renders combined metrics', async () => {
    let resolveMembers!: (members: ScoutMember[]) => void;
    vi.mocked(api.getMembersByBatchIds).mockImplementationOnce(
      () => new Promise((res) => { resolveMembers = res; })
    );

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={vi.fn()}
        selectedBatches={mockBatches}
        onMergeSuccess={vi.fn()}
        userId="user-123"
      />
    );

    expect(screen.getByText('Fusionar Lotes Seleccionados')).toBeInTheDocument();
    expect(screen.getByText('Cargando miembros...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Fusionar lotes/i })).toBeDisabled();
    expect(api.getMembersByBatchIds).toHaveBeenCalledWith([101, 102], 'user-123');

    resolveMembers(defaultFetchedMembers);

    await waitFor(() => {
      expect(screen.getByText('8 miembros únicos')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Fusionar lotes/i })).not.toBeDisabled();
    expect(screen.getByText('Lote #101')).toBeInTheDocument();
    expect(screen.getByText('Lote #102')).toBeInTheDocument();
    expect(screen.getByText('3 miembros')).toBeInTheDocument();
    expect(screen.getByText('5 miembros')).toBeInTheDocument();
    expect(screen.getAllByText('15 ago. 2026').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Grupo San Luis').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Insignia de Madera').length).toBeGreaterThanOrEqual(1);
  });

  it('shows error alert with retry when lazy member load fails and refreshes null legacy counts after retry', async () => {
    const legacyBatches: BatchMergeOption[] = [
      { ...mockBatches[0], memberCount: null },
      { ...mockBatches[1], memberCount: null }
    ];

    vi.mocked(api.getMembersByBatchIds)
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce(defaultFetchedMembers);

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={vi.fn()}
        selectedBatches={legacyBatches}
        onMergeSuccess={vi.fn()}
        userId="user-123"
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText('No se pudieron cargar los miembros de los lotes seleccionados.')
      ).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Fusionar lotes/i })).toBeDisabled();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole('button', { name: /Reintentar/i }));

    await waitFor(() => {
      expect(screen.getByText('8 miembros únicos')).toBeInTheDocument();
    });
    expect(screen.getByText('3 miembros')).toBeInTheDocument();
    expect(screen.getByText('5 miembros')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Fusionar lotes/i })).not.toBeDisabled();
  });

  it('displays consolidated group labels and combined recognition when batches differ', async () => {
    const differingBatches: BatchMergeOption[] = [
      {
        ...mockBatches[0],
        groupTokens: [{ kind: 'id', key: 'id:1', id: 1, label: 'Grupo 1' }],
        groupName: 'Grupo 1',
        recognitionName: 'Insignia de Madera',
        batch: { ...mockBatches[0].batch, group_id: 1, recognition_type: 'sct-wood-badge' }
      },
      {
        ...mockBatches[1],
        groupTokens: [{ kind: 'id', key: 'id:2', id: 2, label: 'Grupo 2' }],
        groupName: 'Grupo 2',
        recognitionName: 'Go Solar',
        batch: { ...mockBatches[1].batch, group_id: 2, recognition_type: 'sct-go-solar' }
      }
    ];

    vi.mocked(api.getMembersByBatchIds).mockResolvedValueOnce([
      makeMember(101, 1, { group_id: 1 }),
      makeMember(102, 1, { group_id: 2 })
    ]);

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={vi.fn()}
        selectedBatches={differingBatches}
        onMergeSuccess={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Grupo 1, Grupo 2')).toBeInTheDocument();
    });
    expect(screen.getByText('Insignia de Madera (combinado)')).toBeInTheDocument();
  });

  it('calls mergeBatches and triggers onMergeSuccess on successful form submission', async () => {
    const onMergeSuccessMock = vi.fn();
    const onCloseMock = vi.fn();

    const mergedBatchResult: Batch = {
      id: 9999,
      comment: 'Fusión final',
      region_id: 1,
      district_id: 10,
      group_id: 100,
      recognition_type: 'sct-wood-badge',
      created_at: '2026-08-15T15:00:00.000Z',
      user_id: 'user-123'
    };

    vi.mocked(api.mergeBatches).mockResolvedValueOnce(mergedBatchResult);

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={onCloseMock}
        selectedBatches={mockBatches}
        onMergeSuccess={onMergeSuccessMock}
        userId="user-123"
      />
    );

    const submitBtn = screen.getByRole('button', { name: /Fusionar lotes/i });
    await waitFor(() => {
      expect(submitBtn).not.toBeDisabled();
    });

    const commentInput = screen.getByPlaceholderText(/Ej.: Lote fusionado correspondiente/i);
    fireEvent.change(commentInput, { target: { value: 'Fusión final' } });

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.mergeBatches).toHaveBeenCalledWith(
        {
          batchIds: [101, 102],
          newComment: 'Fusión final',
          user_id: 'user-123'
        },
        'user-123'
      );
      expect(onMergeSuccessMock).toHaveBeenCalledWith(mergedBatchResult);
    });
  });

  it('displays error alert when mergeBatches fails', async () => {
    vi.mocked(api.mergeBatches).mockRejectedValueOnce(new Error('Falla en Firestore'));

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={vi.fn()}
        selectedBatches={mockBatches}
        onMergeSuccess={vi.fn()}
      />
    );

    const submitBtn = screen.getByRole('button', { name: /Fusionar lotes/i });
    await waitFor(() => {
      expect(submitBtn).not.toBeDisabled();
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText('Falla en Firestore')).toBeInTheDocument();
    });
  });

  it('calls onClose when Cancelar button is clicked', async () => {
    const onCloseMock = vi.fn();
    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={onCloseMock}
        selectedBatches={mockBatches}
        onMergeSuccess={vi.fn()}
      />
    );

    const cancelBtn = screen.getByRole('button', { name: /Cancelar/i });
    fireEvent.click(cancelBtn);

    expect(onCloseMock).toHaveBeenCalled();
  });

  it('shows exact deduplicated count, consolidated duplicates, and non-blocking warning for repeated manual codes across distinct members', async () => {
    vi.mocked(api.getMembersByBatchIds).mockResolvedValueOnce([
      {
        identity: '12345678',
        first_names: 'Ana',
        last_names: 'Perez',
        birth_date: '2005-01-01',
        member_type: 'young',
        status: 'pending',
        batch_id: 101
      },
      {
        identity: '11111111',
        first_names: 'Juan',
        last_names: 'Uno',
        birth_date: '2005-01-01',
        member_type: 'young',
        status: 'active',
        recognition_code: 'SP-001',
        batch_id: 101
      },
      {
        identity: 'V-12.345.678',
        first_names: 'Ana',
        last_names: 'Perez',
        birth_date: '2005-01-01',
        member_type: 'young',
        status: 'active',
        recognition_code: 'SP-002',
        batch_id: 102
      },
      {
        identity: '22222222',
        first_names: 'Maria',
        last_names: 'Dos',
        birth_date: '2005-01-01',
        member_type: 'young',
        status: 'active',
        recognition_code: 'SP-001',
        batch_id: 102
      }
    ]);

    render(
      <MergeBatchesModal
        isOpen={true}
        onClose={vi.fn()}
        selectedBatches={mockBatches}
        onMergeSuccess={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('3 miembros únicos')).toBeInTheDocument();
    });
    expect(screen.getByText('(1 duplicado consolidado)')).toBeInTheDocument();
    expect(
      screen.getByText(/Advertencia: 1 código manual repetido entre miembros distintos/i)
    ).toBeInTheDocument();
    expect(screen.getByText('SP-001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Fusionar lotes/i })).not.toBeDisabled();
  });
});
