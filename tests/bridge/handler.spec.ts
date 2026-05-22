import { describe, expect, test } from 'bun:test';
import { shouldTrigger, buildTriggerForm, type NoteHook } from '../../bridge/handler';

const baseHook: NoteHook = {
  object_kind: 'note',
  object_attributes: { id: 5, note: '/pi please fix', noteable_type: 'MergeRequest' },
  merge_request: { iid: 12, source_branch: 'feat' },
  user: { id: 7, username: 'alice' },
  project: { id: 42, path_with_namespace: 'group/app', default_branch: 'main' },
};

describe('bridge handler', () => {
  test('shouldTrigger true when note starts with trigger', () => {
    expect(shouldTrigger(baseHook, '/pi')).toBe(true);
  });

  test('shouldTrigger false for non-note events', () => {
    expect(shouldTrigger({ ...baseHook, object_kind: 'push' }, '/pi')).toBe(false);
  });

  test('shouldTrigger false when trigger phrase absent', () => {
    expect(
      shouldTrigger(
        { ...baseHook, object_attributes: { ...baseHook.object_attributes, note: 'hello' } },
        '/pi'
      )
    ).toBe(false);
  });

  test('shouldTrigger false when trigger is not the leading command token', () => {
    expect(
      shouldTrigger(
        {
          ...baseHook,
          object_attributes: { ...baseHook.object_attributes, note: 'please /pi do X' },
        },
        '/pi'
      )
    ).toBe(false);
    expect(
      shouldTrigger(
        { ...baseHook, object_attributes: { ...baseHook.object_attributes, note: '/pipeline' } },
        '/pi'
      )
    ).toBe(false);
  });

  test('shouldTrigger allows leading whitespace before the trigger command', () => {
    expect(
      shouldTrigger(
        { ...baseHook, object_attributes: { ...baseHook.object_attributes, note: '  /pi fix' } },
        '/pi'
      )
    ).toBe(true);
  });

  test('buildTriggerForm sets ref to MR source branch and passes event JSON', () => {
    const form = buildTriggerForm(baseHook, { token: 'trig', initialNoteId: 99 });
    expect(form.get('token')).toBe('trig');
    expect(form.get('ref')).toBe('feat');
    expect(form.get('variables[PI_PLATFORM]')).toBe('gitlab');
    expect(form.get('variables[PI_INITIAL_NOTE_ID]')).toBe('99');
    const ev = JSON.parse(form.get('variables[PI_GITLAB_EVENT]') as string);
    expect(ev.merge_request.iid).toBe(12);
  });

  test('buildTriggerForm uses default branch for issue notes', () => {
    const issueHook: NoteHook = {
      object_kind: 'note',
      object_attributes: { id: 5, note: '/pi', noteable_type: 'Issue' },
      issue: { iid: 3 },
      user: { id: 7, username: 'alice' },
      project: { id: 42, path_with_namespace: 'group/app', default_branch: 'main' },
    };
    const form = buildTriggerForm(issueHook, { token: 'trig' });
    expect(form.get('ref')).toBe('main');
  });
});
