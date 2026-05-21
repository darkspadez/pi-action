import { describe, expect, test, afterEach } from 'bun:test';
import { detectPlatform } from '../../src/platform/detect';

describe('detectPlatform', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  test('returns gitlab when GITLAB_CI is true', () => {
    process.env.GITLAB_CI = 'true';
    delete process.env.GITHUB_ACTIONS;
    expect(detectPlatform()).toBe('gitlab');
  });

  test('returns github when GITHUB_ACTIONS is true', () => {
    process.env.GITHUB_ACTIONS = 'true';
    delete process.env.GITLAB_CI;
    expect(detectPlatform()).toBe('github');
  });

  test('defaults to github when neither is set', () => {
    delete process.env.GITLAB_CI;
    delete process.env.GITHUB_ACTIONS;
    expect(detectPlatform()).toBe('github');
  });

  test('honors explicit PI_PLATFORM override', () => {
    process.env.PI_PLATFORM = 'gitlab';
    delete process.env.GITLAB_CI;
    expect(detectPlatform()).toBe('gitlab');
  });
});
