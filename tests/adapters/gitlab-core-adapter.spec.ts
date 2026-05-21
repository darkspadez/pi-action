import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitLabCoreAdapter } from '../../src/adapters/gitlab-core-adapter';

describe('GitLabCoreAdapter', () => {
  const saved = { ...process.env };
  let outFile: string;

  beforeEach(() => {
    outFile = path.join(os.tmpdir(), `pi-out-${Date.now()}-${Math.random()}.env`);
    process.env.PI_OUTPUT_FILE = outFile;
  });

  afterEach(() => {
    process.env = { ...saved };
    if (fs.existsSync(outFile)) {
      fs.unlinkSync(outFile);
    }
  });

  test('getInput reads INPUT_<UPPER_SNAKE> env var', () => {
    process.env.INPUT_PROVIDER = 'anthropic';
    const core = new GitLabCoreAdapter();
    expect(core.getInput('provider')).toBe('anthropic');
  });

  test('getInput trims whitespace and returns empty string when unset', () => {
    process.env.INPUT_MODEL = '  gpt-5.4  ';
    const core = new GitLabCoreAdapter();
    expect(core.getInput('model')).toBe('gpt-5.4');
    expect(core.getInput('missing')).toBe('');
  });

  test('setOutput appends KEY=value lines to the dotenv file', () => {
    const core = new GitLabCoreAdapter();
    core.setOutput('success', true);
    core.setOutput('cost', 0.12);
    const contents = fs.readFileSync(outFile, 'utf8');
    expect(contents).toContain('SUCCESS=true');
    expect(contents).toContain('COST=0.12');
  });

  test('setOutput escapes newlines so multi-line values stay single-line', () => {
    const core = new GitLabCoreAdapter();
    core.setOutput('response', 'line1\nline2');
    const contents = fs.readFileSync(outFile, 'utf8');
    const lines = contents.trim().split('\n');
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe('RESPONSE=line1\\nline2');
  });

  test('setOutput escapes backslashes before newlines', () => {
    const core = new GitLabCoreAdapter();
    core.setOutput('response', 'back\\slash');
    const contents = fs.readFileSync(outFile, 'utf8');
    expect(contents.trim()).toBe('RESPONSE=back\\\\slash');
  });
});
