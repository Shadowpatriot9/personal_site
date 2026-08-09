'use client';

import '../styles/admin.css';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import ThemeSwitcher from '@/components/ThemeSwitcher';
import ProjectsPanel from '@/components/admin/ProjectsPanel';
import ProjectEditor from '@/components/admin/ProjectEditor';
import SitePanel from '@/components/admin/SitePanel';
import { ToastProvider, useToast } from '@/components/admin/Toast';
import AdminLogin from '@/components/admin/AdminLogin';
import type { AdminProject } from '@/components/admin/types';
import type { SiteContent } from '@/lib/siteContent';
import logger from '@/lib/logger';
import apiClient from '@/lib/apiClient';

const STORAGE_KEY = 'adminToken';

/** Runs before paint on the client; degrades to useEffect during SSR. */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * /admin is prerendered with the sign-in form in the HTML, so it paints
 * immediately instead of showing a holding screen first. That HTML paints long
 * before React hydrates, though, which would flash the form at an admin who is
 * already signed in. This runs synchronously while the document is still
 * parsing — ahead of any paint — and marks the document so CSS can keep the
 * form hidden for that one case. The marker is cleared the moment React takes
 * over, so signing out still reveals the form.
 */
const AUTH_PROBE = `try{if(localStorage.getItem('${STORAGE_KEY}'))document.documentElement.dataset.adminAuth='1'}catch(e){}`;

const TABS = [
  { id: 'projects', label: 'Projects' },
  { id: 'site', label: 'Site' },
] as const;

type AdminView = (typeof TABS)[number]['id'];

const mapProjectOrder = (projects: AdminProject[]): AdminProject[] =>
  projects.map((project, index) => ({
    ...project,
    order: typeof project.order === 'number' ? project.order : index,
  }));

const errMessage = (error: unknown, fallback: string) =>
  (error as { data?: { error?: string } })?.data?.error ||
  (error as { message?: string })?.message ||
  fallback;

type EditorState = { mode: 'create' } | { mode: 'edit'; project: AdminProject } | null;

interface WorkspaceProps {
  projects: AdminProject[];
  loading: boolean;
  error: Error | null;
  token: string;
  siteContent: SiteContent | null;
  siteSaving: boolean;
  onSaveSite: (content: SiteContent) => Promise<void>;
  onLogout: () => void;
  onCreate: (payload: AdminProject) => Promise<void>;
  onUpdate: (projectId: string, payload: AdminProject) => Promise<void>;
  onDelete: (projectId: string) => Promise<void>;
  onTogglePublish: (projectId: string, published: boolean) => Promise<void>;
  onReorder: (projects: AdminProject[]) => Promise<void>;
}

/** Authenticated admin UI. Lives inside ToastProvider so it can raise toasts. */
const AdminWorkspace = ({
  projects,
  loading,
  error,
  token,
  siteContent,
  siteSaving,
  onSaveSite,
  onLogout,
  onCreate,
  onUpdate,
  onDelete,
  onTogglePublish,
  onReorder,
}: WorkspaceProps) => {
  const { toast } = useToast();
  const [editing, setEditing] = useState<EditorState>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [view, setView] = useState<AdminView>('projects');

  // Roving focus across the tab rail, per the tablist keyboard pattern.
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!offset) return;
    event.preventDefault();
    const index = TABS.findIndex((tab) => tab.id === view);
    const next = TABS[(index + offset + TABS.length) % TABS.length];
    setView(next.id);
    document.getElementById(`admin-tab-${next.id}`)?.focus();
  };

  // One quiet line of counts under the title, instead of a stats dashboard.
  const summary = useMemo(() => {
    if (loading && projects.length === 0) return '';
    const total = projects.length;
    const published = projects.filter((project) => project.published).length;
    const drafts = total - published;
    if (total === 0) return 'No projects yet';
    const parts = [`${total} ${total === 1 ? 'project' : 'projects'}`, `${published} published`];
    if (drafts > 0) parts.push(`${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`);
    return parts.join(' · ');
  }, [loading, projects]);

  const handleSave = async (payload: Record<string, unknown>) => {
    if (!editing) return;
    setIsSaving(true);
    try {
      if (editing.mode === 'edit') {
        await onUpdate(editing.project._id as string, payload as AdminProject);
        toast('Changes saved');
      } else {
        await onCreate({ ...payload, order: projects.length } as AdminProject);
        toast('Project created');
      }
      setEditing(null);
    } catch (err) {
      toast(errMessage(err, 'Could not save project'), 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Deleting lives in the editor (a deliberate, rare action) rather than on
  // every list row.
  const handleDeleteCurrent = async () => {
    if (!editing || editing.mode !== 'edit') return;
    try {
      await onDelete(editing.project._id as string);
      toast('Project deleted');
      setEditing(null);
    } catch (err) {
      toast(errMessage(err, 'Could not delete project'), 'error');
    }
  };

  if (editing) {
    return (
      <ProjectEditor
        mode={editing.mode}
        initialData={editing.mode === 'edit' ? editing.project : undefined}
        token={token}
        isSaving={isSaving}
        onSave={handleSave}
        onCancel={() => !isSaving && setEditing(null)}
        onDelete={editing.mode === 'edit' ? handleDeleteCurrent : undefined}
      />
    );
  }

  return (
    <div className="admin-shell">
      {/* Same wash-and-grid motif as the sign-in screen. */}
      <div className="admin-art" aria-hidden="true" />

      <header className="admin-topbar">
        <div className="admin-topbar__inner">
          <div className="admin-topbar__brand">
            <Link href="/" className="admin-topbar__mark" aria-label="Home">
              GS
            </Link>
            <span className="admin-topbar__divider" aria-hidden="true">
              /
            </span>
            <span className="admin-topbar__title">Admin</span>
          </div>
          <div className="admin-topbar__actions">
            <Link href="/" className="admin-viewsite-link">
              View site<span aria-hidden="true"> ↗</span>
            </Link>
            <ThemeSwitcher />
            <button type="button" onClick={onLogout} className="ghost-btn btn-sm">
              Log out
            </button>
          </div>
        </div>

        {/* An underlined rail anchored to the header, rather than a pill
            floating over the content. */}
        <div className="admin-tabs">
          <div className="admin-tabs__inner" role="tablist" aria-label="Admin sections">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`admin-tab-${tab.id}`}
                className="admin-tab"
                aria-selected={view === tab.id}
                aria-controls={`admin-panel-${tab.id}`}
                tabIndex={view === tab.id ? 0 : -1}
                onClick={() => setView(tab.id)}
                onKeyDown={handleTabKeyDown}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="admin-main">
        {view === 'projects' ? (
          <div
            key="projects"
            className="admin-view"
            role="tabpanel"
            id="admin-panel-projects"
            aria-labelledby="admin-tab-projects"
          >
            <div className="admin-head">
              <div className="admin-head__text">
                <h1>Projects</h1>
                <p className="admin-head__meta">{summary || ' '}</p>
              </div>
              <button
                type="button"
                className="primary-btn"
                onClick={() => setEditing({ mode: 'create' })}
              >
                New project
              </button>
            </div>

            {error && (
              <div className="admin-banner admin-banner--error" role="alert">
                {error.message}
              </div>
            )}

            <ProjectsPanel
              projects={projects}
              loading={loading}
              onNew={() => setEditing({ mode: 'create' })}
              onEditProject={(project) => setEditing({ mode: 'edit', project })}
              onTogglePublish={onTogglePublish}
              onReorder={onReorder}
            />
          </div>
        ) : (
          <div
            key="site"
            className="admin-view"
            role="tabpanel"
            id="admin-panel-site"
            aria-labelledby="admin-tab-site"
          >
            <div className="admin-head">
              <div className="admin-head__text">
                <h1>Site</h1>
                <p className="admin-head__meta">The homepage introduction and contact links.</p>
              </div>
            </div>

            <SitePanel content={siteContent} saving={siteSaving} onSave={onSaveSite} />
          </div>
        )}
      </main>
    </div>
  );
};

const AdminPage = () => {
  const [token, setToken] = useState('');
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [siteContent, setSiteContent] = useState<SiteContent | null>(null);
  const [siteSaving, setSiteSaving] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  // /admin renders the sign-in form on the very first frame — no holding
  // screen in front of it. The stored token can only be read on the client, so
  // it is picked up here. On a client-side navigation this layout effect runs
  // before the browser paints, so the swap to the workspace is invisible; on a
  // hard load, AUTH_PROBE above covers the window before hydration.
  useIsomorphicLayoutEffect(() => {
    setToken(window.localStorage.getItem(STORAGE_KEY) || '');
    // React owns what is on screen from here on.
    delete document.documentElement.dataset.adminAuth;
  }, []);

  const isAuthenticated = Boolean(token);

  const authHeaders = useMemo(
    () => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    [token],
  );

  const fetchProjects = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return;

      setLoading(true);
      setError(null);

      try {
        const { data } = await apiClient.get('/api/admin/projects', {
          headers: authHeaders,
          signal,
        });
        setProjects(mapProjectOrder(data.projects || []));
      } catch (fetchError: any) {
        if (fetchError?.name === 'AbortError') return;
        logger.error('admin-projects-fetch', fetchError);
        // A 401 means the stored token expired — drop it.
        if (fetchError?.status === 401) {
          setToken('');
          window.localStorage.removeItem(STORAGE_KEY);
        }
        setError(fetchError);
      } finally {
        setLoading(false);
      }
    },
    [authHeaders, token],
  );

  useEffect(() => {
    if (token) {
      const controller = new AbortController();
      fetchProjects(controller.signal);
      return () => controller.abort();
    }
    return undefined;
  }, [token, fetchProjects]);

  const fetchSiteContent = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return;
      try {
        const { data } = await apiClient.get('/api/admin/site-content', {
          headers: authHeaders,
          signal,
        });
        setSiteContent(data.content ?? null);
      } catch (fetchError: any) {
        if (fetchError?.name === 'AbortError') return;
        // Expired tokens are already handled by the projects fetch.
        logger.error('admin-site-content-fetch', fetchError);
      }
    },
    [authHeaders, token],
  );

  useEffect(() => {
    if (token) {
      const controller = new AbortController();
      fetchSiteContent(controller.signal);
      return () => controller.abort();
    }
    return undefined;
  }, [token, fetchSiteContent]);

  const handleLogin = async (username: string, password: string) => {
    setIsAuthenticating(true);
    setLoginError(null);

    try {
      const { data } = await apiClient.post('/api/admin/login', {
        body: { username, password },
      });
      setToken(data.token);
      window.localStorage.setItem(STORAGE_KEY, data.token);
      logger.interaction('admin-login', 'admin-portal', { username });
    } catch (authError: any) {
      const errorMessage = authError?.data?.error || authError?.message || 'Unable to sign in';
      setLoginError(errorMessage);
      logger.error('admin-login-failed', authError, { errorMessage });
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLogout = () => {
    setToken('');
    setProjects([]);
    setSiteContent(null);
    window.localStorage.removeItem(STORAGE_KEY);
  };

  const handleSaveSiteContent = useCallback(
    async (content: SiteContent) => {
      setSiteSaving(true);
      try {
        const { data } = await apiClient.put('/api/admin/site-content', {
          headers: authHeaders,
          body: content,
        });
        setSiteContent(data.content ?? content);
      } finally {
        setSiteSaving(false);
      }
    },
    [authHeaders],
  );

  const handleCreateProject = useCallback(
    async (payload: AdminProject) => {
      await apiClient.post('/api/admin/projects', { headers: authHeaders, body: payload });
      await fetchProjects();
    },
    [authHeaders, fetchProjects],
  );

  const handleUpdateProject = useCallback(
    async (projectId: string, payload: AdminProject) => {
      await apiClient.put(`/api/admin/projects/${projectId}`, {
        headers: authHeaders,
        body: payload,
      });
      await fetchProjects();
    },
    [authHeaders, fetchProjects],
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      await apiClient.delete(`/api/admin/projects/${projectId}`, { headers: authHeaders });
      await fetchProjects();
    },
    [authHeaders, fetchProjects],
  );

  const handleTogglePublish = useCallback(
    async (projectId: string, published: boolean) => {
      await handleUpdateProject(projectId, { published } as unknown as AdminProject);
    },
    [handleUpdateProject],
  );

  const handleReorderProjects = useCallback(
    async (orderedProjects: AdminProject[]) => {
      const payload = orderedProjects.map((project, index) => ({ _id: project._id, order: index }));
      await apiClient.patch('/api/admin/projects', { headers: authHeaders, body: payload });
      setProjects(mapProjectOrder(orderedProjects));
    },
    [authHeaders],
  );

  if (!isAuthenticated) {
    return (
      <>
        <script dangerouslySetInnerHTML={{ __html: AUTH_PROBE }} />
        <AdminLogin onLogin={handleLogin} error={loginError} isSubmitting={isAuthenticating} />
      </>
    );
  }

  return (
    <ToastProvider>
      <AdminWorkspace
        projects={projects}
        loading={loading}
        error={error}
        token={token}
        siteContent={siteContent}
        siteSaving={siteSaving}
        onSaveSite={handleSaveSiteContent}
        onLogout={handleLogout}
        onCreate={handleCreateProject}
        onUpdate={handleUpdateProject}
        onDelete={handleDeleteProject}
        onTogglePublish={handleTogglePublish}
        onReorder={handleReorderProjects}
      />
    </ToastProvider>
  );
};

export default AdminPage;
