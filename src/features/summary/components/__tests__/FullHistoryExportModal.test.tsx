import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { FullHistoryExportModal } from '../FullHistoryExportModal';

describe('FullHistoryExportModal component', () => {
  it('renders 2-year label when onlyRecentTwoYearsLoaded is true and shows estimated record count', () => {
    const onExportLoaded = vi.fn();
    const onClose = vi.fn();
    const currentYear = new Date().getFullYear();
    const prevYear = currentYear - 1;

    render(
      <FullHistoryExportModal
        isOpen={true}
        onClose={onClose}
        loadedRecordCount={45}
        unloadedOlderBatchCount={18}
        unloadedOlderMemberCount={210}
        onlyRecentTwoYearsLoaded={true}
        onExportLoaded={onExportLoaded}
        onLoadAndExportAll={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText(/18 lotes históricos sin cargar \(~210 registros\)/i)).toBeInTheDocument();

    const exportLoadedBtn = screen.getByRole('button', {
      name: `Exportar ${prevYear}–${currentYear} (45 registros)`
    });
    fireEvent.click(exportLoadedBtn);
    expect(onExportLoaded).toHaveBeenCalledTimes(1);

    expect(
      screen.getByRole('button', {
        name: 'Cargar y exportar todo el histórico (+18 lotes)'
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses "Exportar cargados" when extra batches are loaded and omits estimate when member count is null', () => {
    render(
      <FullHistoryExportModal
        isOpen={true}
        onClose={vi.fn()}
        loadedRecordCount={80}
        unloadedOlderBatchCount={10}
        unloadedOlderMemberCount={null}
        onlyRecentTwoYearsLoaded={false}
        onExportLoaded={vi.fn()}
        onLoadAndExportAll={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText(/10 lotes históricos sin cargar/i)).toBeInTheDocument();
    expect(screen.queryByText(/~/)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Exportar cargados (80 registros)' })
    ).toBeInTheDocument();
  });

  it('shows inline loading state and handles error when loading full history fails', async () => {
    const onLoadAndExportAll = vi.fn().mockRejectedValueOnce(new Error('Error de red'));

    render(
      <FullHistoryExportModal
        isOpen={true}
        onClose={vi.fn()}
        loadedRecordCount={10}
        unloadedOlderBatchCount={5}
        unloadedOlderMemberCount={50}
        onlyRecentTwoYearsLoaded={true}
        onExportLoaded={vi.fn()}
        onLoadAndExportAll={onLoadAndExportAll}
      />
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Cargar y exportar todo el histórico (+5 lotes)'
      })
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Error de red');
    });
  });
});
