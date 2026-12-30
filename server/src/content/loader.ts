/**
 * Merges catalog + imported questions + validation overlays + generated bundles, and reads the free samples.
 * A broken file or entry is reported and held back; it never stops the load.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Certification } from '../../../shared/contract.js';
import { accept, emptyRegistry, readBundle } from './bundle.js';
import { questionProblems, type IntegrityContext } from './integrity.js';
import type { Issue, LoadedContent } from './model.js';
import { applyOverlay, baseQuestion } from './overlay.js';
import { readSamples, SAMPLE_FILE } from './samples.js';
import {
  catalogFileSchema,
  certificationSchema,
  describeZodError,
  importedFileSchema,
  importedQuestionSchema,
  overlayFileSchema,
  salvageSchema,
} from './schema.js';

interface JsonFile {
  name: string;
  data: unknown;
}

function readJson(contentDir: string, name: string, issues: Issue[]): JsonFile | null {
  try {
    const text = readFileSync(path.join(contentDir, name), 'utf8');
    return { name, data: JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) };
  } catch (error) {
    issues.push({ level: 'error', file: name, message: `cannot be read: ${(error as Error).message}` });
    return null;
  }
}

function readDirectory(contentDir: string, folder: string, suffix: string, issues: Issue[]): JsonFile[] {
  const dir = path.join(contentDir, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => readJson(contentDir, `${folder}/${name}`, issues))
    .filter((file): file is JsonFile => file !== null);
}

function loadCatalog(contentDir: string, issues: Issue[]): Map<string, Certification> {
  const certifications = new Map<string, Certification>();
  const name = 'catalog.json';
  if (!existsSync(path.join(contentDir, name))) {
    issues.push({ level: 'error', file: name, message: 'missing: no certifications are available' });
    return certifications;
  }
  const file = readJson(contentDir, name, issues);
  if (!file) return certifications;
  const parsed = catalogFileSchema.safeParse(file.data);
  if (!parsed.success) {
    issues.push({ level: 'error', file: name, message: describeZodError(parsed.error) });
    return certifications;
  }
  parsed.data.certifications.forEach((entry, index) => {
    const result = certificationSchema.safeParse(entry);
    if (!result.success) {
      issues.push({ level: 'error', file: name, id: `certifications[${index}]`, message: `skipped: ${describeZodError(result.error)}` });
    } else if (certifications.has(result.data.examCode)) {
      issues.push({ level: 'error', file: name, id: result.data.examCode, message: 'listed twice; the later entry is ignored' });
    } else {
      certifications.set(result.data.examCode, result.data);
    }
  });
  return certifications;
}

interface OverlayRecord {
  file: string;
  examCode: string;
  entry: unknown;
  conflict: boolean;
}

function loadOverlays(contentDir: string, issues: Issue[]): Map<string, OverlayRecord> {
  const overlays = new Map<string, OverlayRecord>();
  for (const { name, data } of readDirectory(contentDir, 'validation', '.json', issues)) {
    const parsed = overlayFileSchema.safeParse(data);
    if (!parsed.success) {
      issues.push({ level: 'error', file: name, message: describeZodError(parsed.error) });
      continue;
    }
    parsed.data.entries.forEach((entry, index) => {
      const id = (entry as { id?: unknown } | null)?.id;
      if (typeof id !== 'string') {
        issues.push({ level: 'error', file: name, id: `entries[${index}]`, message: 'entry has no id' });
        return;
      }
      const existing = overlays.get(id);
      if (existing) {
        existing.conflict = true;
        issues.push({ level: 'error', file: name, id, message: `also reviewed in ${existing.file}` });
      } else {
        overlays.set(id, { file: name, examCode: parsed.data.examCode, entry, conflict: false });
      }
    });
  }
  return overlays;
}

export function loadContent(contentDir: string): LoadedContent {
  const issues: Issue[] = [];
  const certifications = loadCatalog(contentDir, issues);
  const registry = emptyRegistry();
  const context: IntegrityContext = { certifications, groups: registry.groups };
  const content: LoadedContent = { certifications: [...certifications.values()], questions: [], groups: [], samples: new Map(), issues };
  const overlays = loadOverlays(contentDir, issues);

  for (const { name, data } of readDirectory(contentDir, 'questions', '.imported.json', issues)) {
    const parsed = importedFileSchema.safeParse(data);
    if (!parsed.success) {
      issues.push({ level: 'error', file: name, message: describeZodError(parsed.error) });
      continue;
    }
    const { examCode, sourceFiles } = parsed.data;
    parsed.data.questions.forEach((raw, index) => {
      const result = importedQuestionSchema.safeParse(raw);
      const salvaged = result.success ? null : salvageSchema.safeParse(raw);
      if (!result.success && !salvaged?.success) {
        issues.push({ level: 'error', file: name, id: `questions[${index}]`, message: `unreadable, skipped: ${describeZodError(result.error)}` });
        return;
      }
      const imported = result.success
        ? result.data
        : { number: index + 1, topic: '', selectCount: null, domainHeading: '', explanation: '', ...salvaged!.data! };
      const base = baseQuestion(imported, examCode, sourceFiles.questions, context);
      const overlay = overlays.get(base.id);
      overlays.delete(base.id);

      let question = base;
      const problems: string[] = result.success ? [] : [`invalid imported entry: ${describeZodError(result.error)}`];
      const file = overlay?.file ?? name;
      // A review filed under another exam, or one of two reviews, is not applied at all.
      const misfiled: string[] = [];
      if (overlay && overlay.examCode !== examCode) misfiled.push(`reviewed under exam ${overlay.examCode}`);
      if (overlay?.conflict) misfiled.push('reviewed more than once');
      if (overlay && misfiled.length === 0) {
        const applied = applyOverlay(base, overlay.entry, context);
        question = applied.question;
        problems.push(...applied.problems);
      } else {
        // Missing classification is expected before review; a defective question is not.
        const defects = questionProblems(base, context).filter((p) => !p.startsWith('unknown domainId') && !p.startsWith('objectiveId'));
        problems.push(...misfiled, ...defects);
      }
      const loaded = accept(question, problems, file, registry, issues);
      if (loaded) content.questions.push(loaded);
    });
  }

  for (const { name, data } of readDirectory(contentDir, 'generated', '.json', issues)) {
    const bundle = readBundle(data, name, context, registry);
    content.questions.push(...bundle.questions);
    issues.push(...bundle.issues);
  }
  content.groups = [...registry.groups.values()];

  const sampleFile = existsSync(path.join(contentDir, SAMPLE_FILE)) ? readJson(contentDir, SAMPLE_FILE, issues) : null;
  if (sampleFile) {
    content.samples = readSamples(sampleFile.data, certifications, content.questions, registry.incompleteGroups, issues);
  }

  for (const [id, overlay] of overlays) {
    issues.push({ level: 'error', file: overlay.file, id, message: 'refers to a question that does not exist' });
  }
  const used = new Set(content.questions.map((q) => q.question.groupId));
  for (const { group } of content.groups) {
    if (!used.has(group.id)) issues.push({ level: 'warning', file: 'generated', id: group.id, message: 'group has no questions' });
  }
  return content;
}

export const formatIssue = (issue: Issue): string =>
  `${issue.level.toUpperCase()} ${issue.file}${issue.id ? ` [${issue.id}]` : ''}: ${issue.message}`;
