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

  test('treats GITLAB_CI values other than "true" as github', () => {
    process.env.GITLAB_CI = '1';
    delete process.env.PI_PLATFORM;
    expect(detectPlatform()).toBe('github');
  });

  test('normalizes a mixed-case PI_PLATFORM override', () => {
    process.env.PI_PLATFORM = 'GitLab';
    delete process.env.GITLAB_CI;
    expect(detectPlatform()).toBe('gitlab');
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
