import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { HistoricalScopeBar } from '../HistoricalScopeBar';

describe('HistoricalScopeBar component', () => {
  it('renders loaded counts, unloaded batch and member estimate, and triggers full-history load', () => {
    const onLoadAllHistory = vi.fn();

    render(
      <HistoricalScopeBar
        scopeLabel="2025–2026 (Últimos 2 años)"
        loadedBatchCount={12}
        totalBatchCount={50}
        unloadedOlderBatchCount={38}
        unloadedOlderMemberCount={420}
        loadingHistory={false}
        onLoadAllHistory={onLoadAllHistory}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Mostrando 2025–2026 (Últimos 2 años) (12 de 50 lotes)'
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      '+38 lotes históricos (~420 registros)'
    );

    const loadButton = screen.getByRole('button', { name: /Cargar todo el histórico/i });
    expect(loadButton).not.toBeDisabled();
    fireEvent.click(loadButton);
    expect(onLoadAllHistory).toHaveBeenCalledTimes(1);
  });

  it('omits member estimate when unloadedOlderMemberCount is null', () => {
    render(
      <HistoricalScopeBar
        scopeLabel="2025–2026 (Últimos 2 años)"
        loadedBatchCount={5}
        totalBatchCount={10}
        unloadedOlderBatchCount={5}
        unloadedOlderMemberCount={null}
        loadingHistory={false}
        onLoadAllHistory={vi.fn()}
      />
    );

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('+5 lotes históricos');
    expect(status).not.toHaveTextContent('registros');
  });

  it('disables CTA with loading label while loadingHistory is true', () => {
    render(
      <HistoricalScopeBar
        scopeLabel="2025–2026 (Últimos 2 años)"
        loadedBatchCount={5}
        totalBatchCount={10}
        unloadedOlderBatchCount={5}
        unloadedOlderMemberCount={100}
        loadingHistory={true}
        onLoadAllHistory={vi.fn()}
      />
    );

    const loadButton = screen.getByRole('button', { name: /Cargando histórico/i });
    expect(loadButton).toBeDisabled();
  });

  it('hides the expand button when all historical batches are loaded', () => {
    render(
      <HistoricalScopeBar
        scopeLabel="Todo el histórico"
        loadedBatchCount={10}
        totalBatchCount={10}
        unloadedOlderBatchCount={0}
        unloadedOlderMemberCount={0}
        loadingHistory={false}
        onLoadAllHistory={vi.fn()}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(
      'Mostrando Todo el histórico (10 de 10 lotes)'
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
