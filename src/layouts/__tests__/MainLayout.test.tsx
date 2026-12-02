import React, { useEffect } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { MainLayout } from '../MainLayout';
import * as navigationModule from '../../domain/components/navigation';
import * as authFeature from '../../features/auth';
import { recordManualSyncTimestamp } from '../../lib/syncCooldown';

vi.mock('../../domain/components/navigation', () => ({
  runSelectiveDataSync: vi.fn(),
  Sidebar: ({
    isMobileOpen,
    onMobileClose,
    onSyncData,
    isSyncing,
    syncCooldownMs
  }: {
    isMobileOpen?: boolean;
    onMobileClose?: () => void;
    onSyncData?: () => void;
    isSyncing?: boolean;
    syncCooldownMs?: number;
  }) => (
    <div data-testid="mock-sidebar">
      <span>Mock Sidebar</span>
      {isMobileOpen && (
        <button data-testid="close-mobile-sidebar" onClick={onMobileClose}>
          Close Mobile
        </button>
      )}
      <button
        type="button"
        onClick={() => onSyncData?.()}
        disabled={Boolean(isSyncing) || (syncCooldownMs ?? 0) > 0}
        data-testid="mock-sync-trigger"
      >
        Trigger Sync ({syncCooldownMs ?? 0})
      </button>
    </div>
  )
}));

vi.mock('../../features/auth', () => ({
  useAuth: vi.fn()
}));

describe('MainLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.mocked(authFeature.useAuth).mockReturnValue({
      user: {
        uid: 'test-uid',
        email: 'scout@test.com',
        displayName: 'Scout User',
        photoURL: null
      },
      loading: false,
      login: vi.fn(),
      register: vi.fn(),
      logout: vi.fn(),
      resetPassword: vi.fn()
    });
  });

  it('does NOT render Sidebar or mobile header on root landing page route "/"', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <MainLayout>
          <div>Landing Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    expect(screen.getByText('Landing Content')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir menú/i })).not.toBeInTheDocument();
  });

  it('does NOT render Sidebar or mobile header on "/inicio" landing route', () => {
    render(
      <MemoryRouter initialEntries={['/inicio']}>
        <MainLayout>
          <div>Inicio Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    expect(screen.getByText('Inicio Content')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir menú/i })).not.toBeInTheDocument();
  });

  it('does NOT render Sidebar or mobile header on "/login" auth route', () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <MainLayout>
          <div>Login Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    expect(screen.getByText('Login Content')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir menú/i })).not.toBeInTheDocument();
  });

  it('does NOT render Sidebar or mobile header on "/registro" auth route', () => {
    render(
      <MemoryRouter initialEntries={['/registro']}>
        <MainLayout>
          <div>Register Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    expect(screen.getByText('Register Content')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir menú/i })).not.toBeInTheDocument();
  });

  it('renders Sidebar and mobile header on internal application routes like "/lotes"', () => {
    render(
      <MemoryRouter initialEntries={['/lotes']}>
        <MainLayout>
          <div>Batches Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    expect(screen.getByText('Batches Content')).toBeInTheDocument();
    expect(screen.getByTestId('mock-sidebar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Abrir menú/i })).toBeInTheDocument();
  });

  it('opens and closes mobile sidebar when hamburger button is clicked', () => {
    render(
      <MemoryRouter initialEntries={['/lotes']}>
        <MainLayout>
          <div>Batches Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    const openBtn = screen.getByRole('button', { name: /Abrir menú/i });
    fireEvent.click(openBtn);

    expect(screen.getByTestId('close-mobile-sidebar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('close-mobile-sidebar'));
    expect(screen.queryByTestId('close-mobile-sidebar')).not.toBeInTheDocument();
  });

  it('renders an accessible skip link targeting #main-content in both public and app shells', () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={['/']}>
        <MainLayout>
          <div>Public Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    const publicSkipLink = screen.getByRole('link', { name: /Saltar al contenido principal/i });
    expect(publicSkipLink).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');

    rerender(
      <MemoryRouter initialEntries={['/lotes']}>
        <MainLayout>
          <div>App Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    const appSkipLink = screen.getByRole('link', { name: /Saltar al contenido principal/i });
    expect(appSkipLink).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('remounts read-only routes via syncEpoch and shows success toast on selective sync', async () => {
    let mountCount = 0;
    const MountCounter: React.FC = () => {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <div>Read-Only Route</div>;
    };

    vi.mocked(navigationModule.runSelectiveDataSync).mockImplementation(async (uid) => {
      recordManualSyncTimestamp(uid);
      return { totalBatches: 10, prunedBatchCount: 0 };
    });

    render(
      <MemoryRouter initialEntries={['/lotes']}>
        <MainLayout>
          <MountCounter />
        </MainLayout>
      </MemoryRouter>
    );

    expect(mountCount).toBe(1);
    fireEvent.click(screen.getByTestId('mock-sync-trigger'));

    await waitFor(() => {
      expect(screen.getByText('Datos sincronizados con el servidor')).toBeInTheDocument();
    });
    expect(navigationModule.runSelectiveDataSync).toHaveBeenCalledWith('test-uid');
    expect(mountCount).toBe(2);
    expect(screen.getByTestId('mock-sync-trigger')).toBeDisabled();
  });

  it('keeps editor routes (/lotes/nuevo and template designer) mounted without losing drafts during sync', async () => {
    let mountCount = 0;
    const EditorDraft: React.FC = () => {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <input aria-label="Borrador" defaultValue="Sin guardar" />;
    };

    vi.mocked(navigationModule.runSelectiveDataSync).mockImplementation(async (uid) => {
      recordManualSyncTimestamp(uid);
      return { totalBatches: 10, prunedBatchCount: 0 };
    });

    render(
      <MemoryRouter initialEntries={['/reconocimientos/sct-go-solar/plantilla']}>
        <MainLayout>
          <EditorDraft />
        </MainLayout>
      </MemoryRouter>
    );

    expect(mountCount).toBe(1);
    fireEvent.click(screen.getByTestId('mock-sync-trigger'));

    await waitFor(() => {
      expect(screen.getByText('Datos sincronizados con el servidor')).toBeInTheDocument();
    });
    expect(mountCount).toBe(1);
  });

  it('shows error toast without starting cooldown when selective sync fails', async () => {
    vi.mocked(navigationModule.runSelectiveDataSync).mockRejectedValueOnce(new Error('Network fail'));

    render(
      <MemoryRouter initialEntries={['/lotes']}>
        <MainLayout>
          <div>Content</div>
        </MainLayout>
      </MemoryRouter>
    );

    fireEvent.click(screen.getByTestId('mock-sync-trigger'));

    await waitFor(() => {
      expect(
        screen.getByText('No se pudieron sincronizar los datos. Intenta de nuevo.')
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId('mock-sync-trigger')).not.toBeDisabled();
  });
});
