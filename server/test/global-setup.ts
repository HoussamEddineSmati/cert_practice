/**
 * Everything the tests write goes under one folder, removed once the workers have gone: the native
 * libSQL engine keeps files of a closed database open until its process exits.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    tempRoot: string;
  }
}

export default function setup(project: TestProject) {
  const root = mkdtempSync(path.join(tmpdir(), 'azure-practice-tests-'));
  project.provide('tempRoot', root);
  return () => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
