import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  buildContext,
  getNoteableIid,
  isMergeRequestContext,
  parseEvent,
  getTriggeringNoteBody,
} from '../../../src/platform/gitlab/context';
import type { CoreAdapter } from '../../../src/types';

const core: CoreAdapter = {
  getInput: () => '',
  setFailed: () => {},
  setOutput: () => {},
  notice: () => {},
  debug: () => {},
  info: () => {},
  warning: () => {},
};

describe('gitlab context', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_PROJECT_NAMESPACE = 'group';
    process.env.CI_PROJECT_NAME = 'app';
    process.env.CI_SERVER_URL = 'https://gitlab.example.com';
    process.env.CI_PIPELINE_ID = '777';
    process.env.CI_PROJECT_DIR = '/builds/group/app';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  test('getTriggeringNoteBody strips only a leading trigger, preserving in-body mentions', () => {
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pi fix the /pi typo', noteable_type: 'Issue' },
      issue: { iid: 1 },
    });
    expect(getTriggeringNoteBody()).toBe('fix the /pi typo');

    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: 'please /pi do X', noteable_type: 'Issue' },
      issue: { iid: 1 },
    });
    expect(getTriggeringNoteBody()).toBe('please /pi do X');

    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pipeline run', noteable_type: 'Issue' },
      issue: { iid: 1 },
    });
    expect(getTriggeringNoteBody()).toBe('/pipeline run');
  });

  test('buildContext from MR pipeline vars', () => {
    process.env.CI_MERGE_REQUEST_IID = '12';
    const ctx = buildContext();
    expect(ctx.repo).toEqual({ owner: 'group', repo: 'app' });
    expect(ctx.issue.number).toBe(12);
    expect(ctx.eventName).toBe('merge_request');
    expect(ctx.serverUrl).toBe('https://gitlab.example.com');
    expect(ctx.runId).toBe(777);
    expect(ctx.workspace).toBe('/builds/group/app');
  });

  test('parseEvent reads PI_GITLAB_EVENT note payload', () => {
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pi please fix', noteable_type: 'MergeRequest', id: 5 },
      merge_request: { iid: 34 },
      user: { username: 'alice' },
    });
    const ev = parseEvent();
    expect(ev?.object_kind).toBe('note');
    expect(getNoteableIid(ev!)).toBe(34);
    expect(isMergeRequestContext(ev!)).toBe(true);
  });

  test('buildContext prefers webhook MR iid over CI var', () => {
    process.env.CI_MERGE_REQUEST_IID = '12';
    process.env.PI_GITLAB_EVENT = JSON.stringify({
      object_kind: 'note',
      object_attributes: { note: '/pi', noteable_type: 'MergeRequest' },
      merge_request: { iid: 99 },
    });
    expect(buildContext().issue.number).toBe(99);
  });
});
