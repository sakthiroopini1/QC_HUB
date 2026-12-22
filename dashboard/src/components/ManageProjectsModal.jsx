import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FolderKanban,
  Pencil,
  Plus,
  Save,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';
import CustomSelect from './CustomSelect';

const ENV_OPTIONS = [
  { value: 'Beta', label: 'Beta' },
  { value: 'Dev', label: 'Dev' },
  { value: 'Staging', label: 'Staging' },
  { value: 'Prod', label: 'Prod' },
];

function slugifyProjectName(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function notifyProjectsUpdated() {
  window.dispatchEvent(new Event('qc-hub:projects-updated'));
}

export default function ManageProjectsModal({ open, onClose }) {
  const [projects, setProjects] = useState([]);
  const [teamUsers, setTeamUsers] = useState([]);
  const [memberships, setMemberships] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  // Create form state
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [newEnv, setNewEnv] = useState('Beta');
  const [newDescription, setNewDescription] = useState('');
  const [newMemberIds, setNewMemberIds] = useState([]);
  const [creating, setCreating] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Feedback banners
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [projRes, userRes, memRes] = await Promise.all([
        supabase
          .from('projects')
          .select('id, slug, name, description, default_environment, is_active, created_at')
          .order('name'),
        supabase
          .from('user_profiles')
          .select('id, full_name, email, role, is_active')
          .in('role', ['qc_engineer', 'developer'])
          .eq('is_active', true)
          .order('role')
          .order('full_name'),
        supabase.from('project_members').select('project_id, user_id'),
      ]);

      if (projRes.error) throw projRes.error;
      if (userRes.error) throw userRes.error;
      if (memRes.error) throw memRes.error;

      const users = userRes.data || [];
      setProjects(projRes.data || []);
      setTeamUsers(users);
      setMemberships(memRes.data || []);
      // Default-select QC engineers for newly created projects so they can access immediately
      setNewMemberIds((prev) =>
        prev.length > 0
          ? prev
          : users.filter((u) => u.role === 'qc_engineer').map((u) => u.id)
      );
    } catch (err) {
      setLoadError(
        getFriendlyErrorMessage(err, "Couldn't load projects right now. Please try again.")
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFormError('');
    setNotice('');
    setEditingId(null);
    setEditForm(null);
    loadData();
  }, [open, loadData]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const membersByProject = useMemo(() => {
    const map = new Map();
    for (const row of memberships) {
      if (!map.has(row.project_id)) map.set(row.project_id, new Set());
      map.get(row.project_id).add(row.user_id);
    }
    return map;
  }, [memberships]);

  if (!open) return null;

  function handleNameChange(value) {
    setNewName(value);
    if (!slugTouched) {
      setNewSlug(slugifyProjectName(value));
    }
  }

  function toggleNewMember(userId) {
    setNewMemberIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  async function handleCreateProject(e) {
    e.preventDefault();
    const trimmedName = newName.trim();
    const cleanedSlug = slugifyProjectName(newSlug || trimmedName);
    if (!trimmedName) {
      setFormError('Please enter a project name.');
      return;
    }
    if (!cleanedSlug) {
      setFormError('Please enter a valid project slug (letters and numbers).');
      return;
    }

    setCreating(true);
    setFormError('');
    setNotice('');

    try {
      const { data: created, error: insErr } = await supabase
        .from('projects')
        .insert({
          name: trimmedName,
          slug: cleanedSlug,
          description: newDescription.trim(),
          default_environment: newEnv || 'Beta',
          is_active: true,
        })
        .select('id, slug, name, description, default_environment, is_active, created_at')
        .single();

      if (insErr) {
        if (insErr.code === '23505') {
          throw new Error('A project with this slug already exists. Choose a unique slug.');
        }
        throw insErr;
      }

      if (created?.id && newMemberIds.length > 0) {
        const rows = newMemberIds.map((userId) => ({
          project_id: created.id,
          user_id: userId,
        }));
        const { error: memErr } = await supabase
          .from('project_members')
          .upsert(rows, { onConflict: 'project_id,user_id', ignoreDuplicates: true });
        if (memErr) throw memErr;
      }

      setNewName('');
      setNewSlug('');
      setSlugTouched(false);
      setNewEnv('Beta');
      setNewDescription('');
      setNotice(`Added "${trimmedName}" — it is now available in all project dropdowns.`);
      await loadData();
      notifyProjectsUpdated();
    } catch (err) {
      setFormError(
        err?.message?.includes('slug already exists')
          ? err.message
          : getFriendlyErrorMessage(err, "Couldn't create this project. Please try again.")
      );
    } finally {
      setCreating(false);
    }
  }

  function startEditing(proj) {
    const currentSet = membersByProject.get(proj.id) || new Set();
    setEditingId(proj.id);
    setFormError('');
    setEditForm({
      name: proj.name || '',
      description: proj.description || '',
      default_environment: proj.default_environment || 'Beta',
      is_active: proj.is_active !== false,
      memberIds: Array.from(currentSet),
    });
  }

  function toggleEditMember(userId) {
    setEditForm((prev) => {
      if (!prev) return prev;
      const exists = prev.memberIds.includes(userId);
      return {
        ...prev,
        memberIds: exists
          ? prev.memberIds.filter((id) => id !== userId)
          : [...prev.memberIds, userId],
      };
    });
  }

  async function handleSaveEdit(proj) {
    if (!editForm || !proj?.id) return;
    const trimmedName = editForm.name.trim();
    if (!trimmedName) {
      setFormError('Project name cannot be empty.');
      return;
    }

    setSavingEdit(true);
    setFormError('');
    setNotice('');

    try {
      const { error: updErr } = await supabase
        .from('projects')
        .update({
          name: trimmedName,
          description: editForm.description.trim(),
          default_environment: editForm.default_environment || 'Beta',
          is_active: Boolean(editForm.is_active),
        })
        .eq('id', proj.id);
      if (updErr) throw updErr;

      const existingIds = membersByProject.get(proj.id) || new Set();
      const desiredIds = new Set(editForm.memberIds || []);

      const toAdd = Array.from(desiredIds)
        .filter((uid) => !existingIds.has(uid))
        .map((uid) => ({ project_id: proj.id, user_id: uid }));
      const toRemove = Array.from(existingIds).filter((uid) => !desiredIds.has(uid));

      if (toAdd.length > 0) {
        const { error: addErr } = await supabase
          .from('project_members')
          .upsert(toAdd, { onConflict: 'project_id,user_id', ignoreDuplicates: true });
        if (addErr) throw addErr;
      }

      if (toRemove.length > 0) {
        const { error: delErr } = await supabase
          .from('project_members')
          .delete()
          .eq('project_id', proj.id)
          .in('user_id', toRemove);
        if (delErr) throw delErr;
      }

      setEditingId(null);
      setEditForm(null);
      setNotice(`Saved changes to "${trimmedName}".`);
      await loadData();
      notifyProjectsUpdated();
    } catch (err) {
      setFormError(
        getFriendlyErrorMessage(err, "Couldn't save project changes. Please try again.")
      );
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="manage-projects-title"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-surface-container border border-outline rounded-2xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-outline bg-surface-container-low">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-primary text-on-primary flex items-center justify-center shrink-0">
              <FolderKanban className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2
                id="manage-projects-title"
                className="font-headline text-lg font-bold text-on-surface"
              >
                Manage Projects
              </h2>
              <p className="text-xs text-muted">
                Add or update QC Hub projects and assign team access
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
          {(loadError || formError) && (
            <div className="rounded-xl bg-error-tint border border-error/20 px-3.5 py-2.5 text-xs text-error flex items-center justify-between gap-2">
              <span>{loadError || formError}</span>
              <button
                type="button"
                onClick={() => {
                  setLoadError('');
                  setFormError('');
                }}
                aria-label="Dismiss error"
                className="p-0.5 rounded hover:bg-error/10 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {notice && (
            <div className="rounded-xl bg-success/10 border border-success/30 px-3.5 py-2.5 text-xs text-on-surface flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
                {notice}
              </span>
              <button
                type="button"
                onClick={() => setNotice('')}
                aria-label="Dismiss message"
                className="p-0.5 rounded text-muted hover:text-on-surface cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Add New Project Form */}
          <form
            onSubmit={handleCreateProject}
            className="rounded-xl border border-outline bg-surface p-4 flex flex-col gap-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-on-surface">
                Add New Project
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <label className="sm:col-span-5 flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">
                  Project Name <span className="text-error">*</span>
                </span>
                <input
                  type="text"
                  required
                  disabled={creating}
                  value={newName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="e.g., Accozen Mobile"
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                />
              </label>

              <label className="sm:col-span-4 flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">Slug</span>
                <input
                  type="text"
                  required
                  disabled={creating}
                  value={newSlug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setNewSlug(e.target.value);
                  }}
                  placeholder="accozen-mobile"
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container font-mono text-xs text-on-surface focus:border-primary-hover focus:outline-none"
                />
              </label>

              <div className="sm:col-span-3 flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">Environment</span>
                <CustomSelect
                  ariaLabel="Default Environment"
                  value={newEnv}
                  onChange={setNewEnv}
                  options={ENV_OPTIONS}
                  className="w-full"
                />
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-semibold text-on-surface">
                Description <span className="text-muted font-normal">(optional)</span>
              </span>
              <input
                type="text"
                disabled={creating}
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Short summary of the product or app..."
                className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
              />
            </label>

            {teamUsers.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-on-surface">
                  <Users className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
                  Assign QC / Developer Access
                  <span className="text-muted font-normal">(Admins always have access)</span>
                </span>
                <div className="flex flex-wrap gap-2">
                  {teamUsers.map((u) => {
                    const checked = newMemberIds.includes(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => toggleNewMember(u.id)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                          checked
                            ? 'bg-primary-tint border-primary text-on-surface font-semibold'
                            : 'bg-surface-container border-outline text-on-surface-variant hover:border-outline-strong'
                        }`}
                      >
                        <span>{u.full_name || u.email}</span>
                        <span className="font-mono text-[10px] text-muted uppercase">
                          {u.role === 'qc_engineer' ? 'QC' : 'DEV'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-60 cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>{creating ? 'Adding…' : 'Add Project'}</span>
              </button>
            </div>
          </form>

          {/* Existing Projects List */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Existing Projects ({projects.length})
              </h3>
            </div>

            {loading && projects.length === 0 ? (
              <p className="text-xs text-muted py-4 text-center">Loading projects…</p>
            ) : projects.length === 0 ? (
              <p className="text-xs text-muted py-4 text-center">No projects found yet.</p>
            ) : (
              <div className="divide-y divide-outline border border-outline rounded-xl bg-surface-container overflow-hidden">
                {projects.map((proj) => {
                  const isEditing = editingId === proj.id && editForm !== null;
                  const memberCount = membersByProject.get(proj.id)?.size || 0;

                  if (isEditing) {
                    return (
                      <div key={proj.id} className="p-4 bg-surface flex flex-col gap-3">
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                          <label className="sm:col-span-6 flex flex-col gap-1">
                            <span className="text-[11px] font-semibold text-on-surface">Name</span>
                            <input
                              type="text"
                              disabled={savingEdit}
                              value={editForm.name}
                              onChange={(e) =>
                                setEditForm((prev) => ({ ...prev, name: e.target.value }))
                              }
                              className="px-3 py-1.5 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                            />
                          </label>
                          <div className="sm:col-span-3 flex flex-col gap-1">
                            <span className="text-[11px] font-semibold text-on-surface">
                              Environment
                            </span>
                            <CustomSelect
                              size="sm"
                              ariaLabel="Edit Environment"
                              value={editForm.default_environment}
                              onChange={(val) =>
                                setEditForm((prev) => ({ ...prev, default_environment: val }))
                              }
                              options={ENV_OPTIONS}
                              className="w-full"
                            />
                          </div>
                          <div className="sm:col-span-3 flex flex-col gap-1">
                            <span className="text-[11px] font-semibold text-on-surface">
                              Status
                            </span>
                            <button
                              type="button"
                              disabled={savingEdit}
                              onClick={() =>
                                setEditForm((prev) => ({ ...prev, is_active: !prev.is_active }))
                              }
                              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                                editForm.is_active
                                  ? 'bg-success/10 border-success/30 text-success'
                                  : 'bg-surface-variant border-outline-strong text-muted'
                              }`}
                            >
                              {editForm.is_active ? 'Active' : 'Archived'}
                            </button>
                          </div>
                        </div>

                        <label className="flex flex-col gap-1">
                          <span className="text-[11px] font-semibold text-on-surface">
                            Description
                          </span>
                          <input
                            type="text"
                            disabled={savingEdit}
                            value={editForm.description}
                            onChange={(e) =>
                              setEditForm((prev) => ({ ...prev, description: e.target.value }))
                            }
                            placeholder="Optional description..."
                            className="px-3 py-1.5 rounded-lg border border-outline-strong bg-surface-container text-xs text-on-surface focus:border-primary-hover focus:outline-none"
                          />
                        </label>

                        {teamUsers.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {teamUsers.map((u) => {
                              const checked = editForm.memberIds.includes(u.id);
                              return (
                                <button
                                  key={u.id}
                                  type="button"
                                  disabled={savingEdit}
                                  onClick={() => toggleEditMember(u.id)}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                                    checked
                                      ? 'bg-primary-tint border-primary text-on-surface font-semibold'
                                      : 'bg-surface-container border-outline text-on-surface-variant'
                                  }`}
                                >
                                  <span>{u.full_name || u.email}</span>
                                  <span className="font-mono text-[10px] text-muted uppercase">
                                    {u.role === 'qc_engineer' ? 'QC' : 'DEV'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => {
                              setEditingId(null);
                              setEditForm(null);
                            }}
                            className="px-3 py-1.5 rounded-lg border border-outline-strong text-xs font-medium text-on-surface-variant hover:bg-surface-variant cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSaveEdit(proj)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-60 cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{savingEdit ? 'Saving…' : 'Save'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={proj.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-surface transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-on-surface truncate">
                            {proj.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-surface-variant font-mono text-[11px] text-on-surface-variant">
                            {proj.slug}
                          </span>
                          <span className="px-1.5 py-0.5 rounded border border-outline bg-surface text-[10px] font-medium text-muted">
                            {proj.default_environment || 'Beta'}
                          </span>
                          {proj.is_active === false && (
                            <span className="px-1.5 py-0.5 rounded bg-surface-variant text-[10px] font-semibold uppercase text-muted">
                              Archived
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-muted">
                          {proj.description && <span className="truncate">{proj.description}</span>}
                          {proj.description && <span>·</span>}
                          <span className="tabular-nums">
                            {memberCount} assigned {memberCount === 1 ? 'member' : 'members'}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => startEditing(proj)}
                        title="Edit project"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface-variant shrink-0 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-outline bg-surface flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm font-medium text-on-surface-variant hover:bg-surface-variant cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
