/**
 * @file Pure logic for the GitLab → pipeline-trigger bridge.
 */

export interface NoteHook {
  object_kind: string;
  object_attributes: {
    id?: number;
    note?: string;
    noteable_type?: 'Issue' | 'MergeRequest' | string;
    created_at?: string;
  };
  merge_request?: { iid?: number; source_branch?: string };
  issue?: { iid?: number };
  user?: { id?: number; username?: string };
  project?: { id?: number; path_with_namespace?: string; default_branch?: string };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasLeadingTrigger(note: string, trigger: string): boolean {
  const command = trigger.trim();
  if (!command) {
    return false;
  }
  return new RegExp(`^\\s*${escapeRegExp(command)}(?=$|\\s)`).test(note);
}

export function shouldTrigger(hook: NoteHook, trigger: string): boolean {
  if (hook.object_kind !== 'note') {
    return false;
  }
  const note = hook.object_attributes?.note ?? '';
  return hasLeadingTrigger(note, trigger);
}

export function isMergeRequest(hook: NoteHook): boolean {
  return (
    hook.object_attributes?.noteable_type === 'MergeRequest' || hook.merge_request !== undefined
  );
}

/** The git ref the triggered pipeline should run against. */
export function resolveRef(hook: NoteHook): string {
  if (isMergeRequest(hook) && hook.merge_request?.source_branch) {
    return hook.merge_request.source_branch;
  }
  return hook.project?.default_branch ?? 'main';
}

export interface TriggerOptions {
  /** Pipeline trigger token. */
  token: string;
  /** Pre-posted progress note id, if the bridge created one. */
  initialNoteId?: number;
}

/** Build the form body for POST /projects/:id/trigger/pipeline. */
export function buildTriggerForm(hook: NoteHook, opts: TriggerOptions): URLSearchParams {
  const form = new URLSearchParams();
  form.set('token', opts.token);
  form.set('ref', resolveRef(hook));
  form.set('variables[PI_PLATFORM]', 'gitlab');
  form.set('variables[PI_GITLAB_EVENT]', JSON.stringify(hook));
  if (opts.initialNoteId !== undefined) {
    form.set('variables[PI_INITIAL_NOTE_ID]', String(opts.initialNoteId));
  }
  return form;
}
