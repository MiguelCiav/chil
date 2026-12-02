import React, { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, Link } from 'react-router-dom';
import { Menu } from 'lucide-react';
import logo from '../assets/CHIL_LOGO.png';
import { Toast, ToastVariant } from '../components';
import { runSelectiveDataSync, Sidebar } from '../domain/components/navigation';
import { useAuth } from '../features/auth';
import {
  getRemainingSyncCooldownMs,
  subscribeSyncCooldown
} from '../lib/syncCooldown';

interface MainLayoutProps {
  children: ReactNode;
}

const TEMPLATE_EDITOR_ROUTE_REGEX = /^\/reconocimientos\/[^/]+\/plantilla$/;

export const MainLayout: React.FC<MainLayoutProps> = ({ children }) => {
  const location = useLocation();
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const isLandingPage = location.pathname === '/' || location.pathname === '/inicio';
  const isAuthPage = location.pathname === '/login' || location.pathname === '/registro';
  const isPublicPage = isLandingPage || isAuthPage;
  const isEditorRoute =
    location.pathname === '/lotes/nuevo' || TEMPLATE_EDITOR_ROUTE_REGEX.test(location.pathname);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [prevPathname, setPrevPathname] = useState(location.pathname);
  const [syncEpoch, setSyncEpoch] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncCooldownMs, setSyncCooldownMs] = useState(() => getRemainingSyncCooldownMs(uid));
  const [prevUid, setPrevUid] = useState<string | null>(uid);
  const [toast, setToast] = useState<{ message: string; variant: ToastVariant } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Close mobile menu automatically on route change during render
  if (prevPathname !== location.pathname) {
    setPrevPathname(location.pathname);
    setIsMobileMenuOpen(false);
  }

  // Re-read cooldown state synchronously during render when active UID changes
  if (prevUid !== uid) {
    setPrevUid(uid);
    setSyncCooldownMs(getRemainingSyncCooldownMs(uid));
  }

  // Subscribe to cross-tab cooldown updates
  useEffect(() => {
    return subscribeSyncCooldown(uid, () => {
      setSyncCooldownMs(getRemainingSyncCooldownMs(uid));
    });
  }, [uid]);

  // Tick remaining cooldown every second while active
  useEffect(() => {
    if (!uid || syncCooldownMs <= 0) {
      return;
    }
    const timer = setInterval(() => {
      const remaining = getRemainingSyncCooldownMs(uid);
      setSyncCooldownMs(remaining);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [uid, syncCooldownMs]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((message: string, variant: ToastVariant) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ message, variant });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 4000);
  }, []);

  const handleSyncData = useCallback(async () => {
    if (!uid || isSyncing) {
      return;
    }
    const remaining = getRemainingSyncCooldownMs(uid);
    if (remaining > 0) {
      setSyncCooldownMs(remaining);
      return;
    }

    setIsSyncing(true);
    try {
      await runSelectiveDataSync(uid);
      setSyncCooldownMs(getRemainingSyncCooldownMs(uid));
      setSyncEpoch((prev) => prev + 1);
      showToast('Datos sincronizados con el servidor', 'success');
    } catch (err) {
      console.error('Selective data sync failed:', err);
      showToast('No se pudieron sincronizar los datos. Intenta de nuevo.', 'error');
    } finally {
      setIsSyncing(false);
    }
  }, [uid, isSyncing, showToast]);

  if (isPublicPage) {
    return (
      <div className="min-h-screen bg-primary/5 flex flex-col font-sans">
        <a href="#main-content" className="skip-link">
          Saltar al contenido principal
        </a>
        <main
          id="main-content"
          tabIndex={-1}
          className={`flex-1 focus:outline-none ${isLandingPage ? 'p-0' : 'p-4 sm:p-6 lg:p-8'}`}
        >
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-primary/5 flex flex-col md:flex-row font-sans">
      <a href="#main-content" className="skip-link">
        Saltar al contenido principal
      </a>

      {toast && (
        <Toast
          message={toast.message}
          variant={toast.variant}
          onDismiss={() => setToast(null)}
        />
      )}

      {/* Mobile Top Bar */}
      <header className="md:hidden h-14 bg-white border-b border-gray-200 px-4 flex items-center justify-between sticky top-0 z-40">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(true)}
            className="p-1.5 rounded-lg text-neutral/80 hover:text-neutral hover:bg-gray-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Abrir menú"
          >
            <Menu className="w-6 h-6" aria-hidden="true" />
          </button>
          <Link to={user ? '/lotes' : '/'} className="flex items-center gap-2 hover:opacity-90 transition-opacity">
            <img src={logo} alt="Chil Logo" className="h-7 w-7 object-contain" />
            <span className="font-display text-primary font-bold text-lg tracking-tight">Chil</span>
          </Link>
        </div>
      </header>

      {/* Responsive Collapsible Sidebar */}
      <Sidebar
        isMobileOpen={isMobileMenuOpen}
        onMobileClose={() => setIsMobileMenuOpen(false)}
        onSyncData={handleSyncData}
        isSyncing={isSyncing}
        syncCooldownMs={syncCooldownMs}
      />

      {/* Main Content Area — remounts read-only views on syncEpoch without disturbing active editors */}
      <main
        key={isEditorRoute ? 'editor' : syncEpoch}
        id="main-content"
        tabIndex={-1}
        className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 lg:p-8 focus:outline-none"
      >
        {children}
      </main>
    </div>
  );
};
