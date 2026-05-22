import { describe, expect, test, beforeEach } from 'bun:test';
import {
  setCoreAdapter,
  getCoreAdapter,
  resetModuleContext,
  isModuleContextInitialized,
} from '../../../src/platform/gitlab/index';
import type { CoreAdapter } from '../../../src/types';

function mockCore(): CoreAdapter {
  return {
    getInput: () => '',
    setFailed: () => {},
    setOutput: () => {},
    notice: () => {},
    debug: () => {},
    info: () => {},
    warning: () => {},
  };
}

describe('gitlab module context', () => {
  beforeEach(() => resetModuleContext());

  test('isModuleContextInitialized false before set', () => {
    expect(isModuleContextInitialized()).toBe(false);
  });

  test('setCoreAdapter then getCoreAdapter returns it', () => {
    const c = mockCore();
    setCoreAdapter(c);
    expect(getCoreAdapter()).toBe(c);
    expect(isModuleContextInitialized()).toBe(true);
  });

  test('getCoreAdapter throws when uninitialized', () => {
    expect(() => getCoreAdapter()).toThrow(/not initialized/);
  });
});
