import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  LayoutDashboard,
  CalendarDays,
  CheckSquare,
  ClipboardCheck,
  Bug,
  FolderKanban,
  KeyRound,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import ChangePasswordModal from './ChangePasswordModal';
import ManageProjectsModal from './ManageProjectsModal';

export default function AppLayout() {
  const { profile, role, signOut } = useAuth();
  const [pwOpen, setPwOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [pendingDraftsCount, setPendingDraftsCount] = useState(0);

  const isAdmin = role === 'admin';
  const isDeveloper = role === 'developer';
  const canManageTasks = role === 'admin' || role === 'qc_engineer';

  const loadPendingDraftsCount = useCallback(async () => {
    if (!canManageTasks || !profile?.id) {
      setPendingDraftsCount(0);
      return;
    }
    try {
      const { count, error } = await supabase
        .from('task_drafts')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'draft');
      if (!error && typeof count === 'number') {
        setPendingDraftsCount(count);
      }
    } catch {
      // Gracefully ignore if migration has not been executed yet
    }
  }, [canManageTasks, profile?.id]);

  useEffect(() => {
    loadPendingDraftsCount();
    const handler = () => loadPendingDraftsCount();
    window.addEventListener('qc-hub:drafts-updated', handler);
    return () => window.removeEventListener('qc-hub:drafts-updated', handler);
  }, [loadPendingDraftsCount]);

  const navItems = isDeveloper
    ? [{ to: '/bugs', label: 'Bugs', icon: Bug }]
    : [
        { to: '/overview', label: 'Overview', icon: LayoutDashboard },
        { to: '/daily-logs', label: 'Daily Logs', icon: CalendarDays },
        ...(canManageTasks
          ? [
              {
                to: '/tasks',
                label: 'Tasks & Drafts',
                icon: CheckSquare,
                badge: pendingDraftsCount > 0 ? pendingDraftsCount : null,
              },
            ]
          : []),
        { to: '/test-runs', label: 'Test Runs', icon: ClipboardCheck },
        { to: '/bugs', label: 'Bugs', icon: Bug },
      ];

  const displayName = profile?.full_name || profile?.email || 'QC User';
  const initial = displayName.charAt(0).toUpperCase();

  const sidebarContent = (
    <div className="h-full flex flex-col bg-surface-container border-r border-outline overflow-hidden">
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="px-6 pt-6 pb-4">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-primary inline-block shrink-0" />
            <span className="font-headline text-xl font-bold text-on-surface tracking-tight">
              QC HUB
            </span>
          </div>
          <p className="text-xs text-muted mt-0.5">Quality &amp; Defect Portal</p>
        </div>

        <div className="border-t border-outline mx-4 my-1" />

        <nav aria-label="Main Menu" className="px-3 pt-4">
          <p className="px-3 mb-2 text-[11px] font-semibold tracking-wider text-muted uppercase">
            MAIN MENU
          </p>
          <ul className="flex flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    onClick={() => setMobileNavOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm transition-colors ${
                        isActive
                          ? 'bg-primary text-on-primary font-semibold'
                          : 'text-on-surface-variant hover:bg-surface-variant font-medium'
                      }`
                    }
                  >
                    <Icon className="w-[18px] h-[18px] shrink-0" />
                    <span className="flex-1 truncate">{item.label}</span>
                    {item.badge != null && (
                      <span className="px-1.5 py-0.5 rounded-full bg-surface-container text-on-surface border border-outline text-[10px] font-bold tabular-nums leading-none">
                        {item.badge}
                      </span>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <div className="p-4 border-t border-outline flex flex-col gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-avatar-amber text-on-primary flex items-center justify-center shrink-0 font-semibold text-sm">
            {initial}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-on-surface truncate">{displayName}</p>
            <p className="text-xs text-muted truncate">{profile?.email}</p>
            <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-surface-variant text-[10px] font-mono uppercase text-on-surface-variant">
              {role}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-1 pl-1">
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setProjectsOpen(true);
              }}
              className="flex items-center gap-2.5 py-1.5 text-xs font-medium text-on-surface-variant hover:text-on-surface cursor-pointer text-left"
            >
              <FolderKanban className="w-4 h-4" />
              <span>Manage Projects</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPwOpen(true)}
            className="flex items-center gap-2.5 py-1.5 text-xs font-medium text-on-surface-variant hover:text-on-surface cursor-pointer text-left"
          >
            <KeyRound className="w-4 h-4" />
            <span>Change Password</span>
          </button>
          <button
            type="button"
            onClick={signOut}
            className="flex items-center gap-2.5 py-1.5 text-xs font-medium text-error hover:opacity-80 cursor-pointer text-left"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full flex bg-surface">
      {/* Desktop 220px Sidebar */}
      <aside className="hidden lg:block w-[220px] shrink-0 sticky top-0 h-dvh">
        {sidebarContent}
      </aside>

      {/* Mobile Top Bar & Drawer */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="lg:hidden no-print flex items-center justify-between px-4 py-3 bg-surface-container border-b border-outline">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-primary inline-block" />
            <span className="font-headline text-base font-bold">QC HUB</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileNavOpen((v) => !v)}
            aria-label="Toggle navigation"
            className="p-2 rounded-lg hover:bg-surface-variant cursor-pointer"
          >
            {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </header>

        {mobileNavOpen && (
          <div className="lg:hidden fixed inset-0 z-40 flex">
            <div className="w-[240px] h-dvh">{sidebarContent}</div>
            <div
              className="flex-1 bg-black/40"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
          </div>
        )}

        <main className="flex-1 min-w-0 px-4 sm:px-7 py-6">
          <Outlet />
        </main>
      </div>

      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} />
      {isAdmin && (
        <ManageProjectsModal open={projectsOpen} onClose={() => setProjectsOpen(false)} />
      )}
    </div>
  );
}
