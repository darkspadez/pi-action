import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { resetModuleContext } from '../../../src/platform/gitlab/index';
import {
  formatExecutionTime,
  formatNumber,
  prependHeader,
  noteablePath,
} from '../../../src/platform/gitlab/comments';
import { Temporal } from '@js-temporal/polyfill';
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

describe('gitlab comment helpers', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    resetModuleContext(core);
    process.env = { ...saved };
    process.env.CI_PROJECT_ID = '42';
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  test('formatExecutionTime renders compact units', () => {
    expect(formatExecutionTime(Temporal.Duration.from({ seconds: 90 }))).toBe('1m 30s');
    expect(formatExecutionTime(Temporal.Duration.from({ seconds: 0 }))).toBe('0s');
  });

  test('formatNumber abbreviates thousands/millions', () => {
    expect(formatNumber(1500)).toBe('1.5K');
    expect(formatNumber(2_000_000)).toBe('2.0M');
    expect(formatNumber(42)).toBe('42');
  });

  test('prependHeader is idempotent (strips an existing header)', () => {
    const sentinel = '> 🤖 **Pi Action**';
    const once = prependHeader('Body');
    const twice = prependHeader(once);
    expect(twice.split(sentinel).length - 1).toBe(1);
    expect(twice).toContain('Body');
  });

  test('noteablePath builds MR vs issue path', () => {
    expect(noteablePath('merge_requests', 7)).toBe('/projects/42/merge_requests/7');
    expect(noteablePath('issues', 9)).toBe('/projects/42/issues/9');
  });
});
