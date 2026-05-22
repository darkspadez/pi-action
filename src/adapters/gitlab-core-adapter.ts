/**
 * @file CoreAdapter implementation for GitLab CI.
 *
 * Inputs: read from `INPUT_<UPPER_SNAKE>` env vars (set by the CI template),
 * matching @actions/core's getInput naming so config code is identical.
 * Outputs: appended as `KEY=value` lines to a dotenv file ($PI_OUTPUT_FILE,
 * default `pi.env`) that the job exposes via artifacts:reports:dotenv.
 * Logging: plain stdout/stderr; debug gated on CI_DEBUG_TRACE/PI_DEBUG.
 */

import * as fs from 'node:fs';
import type { CoreAdapter } from '../types';

function toUpperSnake(name: string): string {
  return name.replace(/ /g, '_').toUpperCase();
}

function inputEnvName(name: string): string {
  return `INPUT_${toUpperSnake(name)}`;
}

export class GitLabCoreAdapter implements CoreAdapter {
  private readonly outputFile: string;

  constructor() {
    this.outputFile = process.env.PI_OUTPUT_FILE ?? 'pi.env';
  }

  getInput(name: string): string {
    return (process.env[inputEnvName(name)] ?? '').trim();
  }

  setOutput(name: string, value: string | number | boolean): void {
    const key = toUpperSnake(name);
    // dotenv reports must be single-line KEY=value; escape newlines.
    const safe = String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
    fs.appendFileSync(this.outputFile, `${key}=${safe}\n`);
  }

  setFailed(error: Error): void {
    process.stderr.write(`ERROR: ${error.message}\n`);
    process.exitCode = 1;
  }

  notice(message: string): void {
    process.stdout.write(`NOTICE: ${message}\n`);
  }

  warning(message: string): void {
    process.stdout.write(`WARNING: ${message}\n`);
  }

  info(message: string): void {
    process.stdout.write(`${message}\n`);
  }

  debug(message: string): void {
    if (process.env.PI_DEBUG === 'true' || process.env.CI_DEBUG_TRACE === 'true') {
      process.stdout.write(`DEBUG: ${message}\n`);
    }
  }
}
