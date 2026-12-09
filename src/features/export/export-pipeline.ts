/**
 * The export pipeline, free of UI and browser APIs:
 * 1. the engine validates the pending operations (error issues block the export);
 * 2. the engine worker applies them to the original, immutable bytes (it re-parses and
 *    verifies its own output; null bytes are an error);
 * 3. the result is opened again on the main thread, independently of the engine (PDF.js
 *    in the browser), and its page count must equal the original's.
 * Without operations the original bytes are exported unchanged.
 */
import type { ApplyResult, EditOperation, OpIssue } from '@/lib/pdf/engine/types';

export interface ExportEngine {
  validate(ops: EditOperation[]): Promise<OpIssue[]>;
  apply(ops: EditOperation[]): Promise<ApplyResult>;
}

export interface ExportInput {
  ops: readonly EditOperation[];
  /** Null when the engine failed or the document is view-only. */
  engine: ExportEngine | null;
  /** A copy of the original file bytes. */
  originalBytes: () => Uint8Array;
  expectedPageCount: number;
  /** Opens the bytes with an independent parser and returns the page count. */
  countPages: (bytes: Uint8Array) => Promise<number>;
}

/** An error issue that blocks the export, with a description of the operation. */
export interface ExportProblem {
  opId: string;
  /** e.g. 'Edited text “Hello” (page 2)', or 'Document'. */
  subject: string;
  code: string;
  message: string;
  pageIndex: number | null;
}

export type ExportOutcome =
  | { status: 'ok'; bytes: Uint8Array; unchanged: boolean; warnings: OpIssue[] }
  | { status: 'blocked'; problems: ExportProblem[] }
  | { status: 'failed'; message: string };

const SUBJECT_TEXT_LIMIT = 40;

function quote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  const short =
    chars.length > SUBJECT_TEXT_LIMIT ? `${chars.slice(0, SUBJECT_TEXT_LIMIT).join('')}…` : flat;
  return `“${short}”`;
}

/** A short human description of an operation for error lists. */
export function describeOp(op: EditOperation): string {
  const page = `(page ${op.pageIndex + 1})`;
  switch (op.kind) {
    case 'add':
      return `Added text ${quote(op.text)} ${page}`;
    case 'replace':
      return op.text === '' ? `Deleted text ${page}` : `Edited text ${quote(op.text)} ${page}`;
    case 'delete':
      return `Deleted text ${page}`;
  }
}

/** The blocking problems among `issues`, described with their operations. */
export function exportProblems(
  issues: readonly OpIssue[],
  ops: readonly EditOperation[],
): ExportProblem[] {
  return issues
    .filter((issue) => issue.severity === 'error')
    .map((issue) => {
      const op = ops.find((o) => o.id === issue.opId);
      return {
        opId: issue.opId,
        subject: op ? describeOp(op) : 'Document',
        code: issue.code,
        message: issue.message,
        pageIndex: op ? op.pageIndex : null,
      };
    });
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'unknown error';
}

export async function buildExport(input: ExportInput): Promise<ExportOutcome> {
  const ops = [...input.ops];
  if (ops.length === 0) {
    return { status: 'ok', bytes: input.originalBytes(), unchanged: true, warnings: [] };
  }
  const engine = input.engine;
  if (!engine) {
    return {
      status: 'failed',
      message: 'The PDF engine is not available, so the edits cannot be saved.',
    };
  }

  let result: ApplyResult;
  try {
    const validation = await engine.validate(ops);
    const blocking = exportProblems(validation, ops);
    if (blocking.length > 0) return { status: 'blocked', problems: blocking };
    result = await engine.apply(ops);
  } catch (error) {
    return { status: 'failed', message: `The edits could not be applied: ${errorMessage(error)}.` };
  }
  const applyProblems = exportProblems(result.issues, ops);
  if (applyProblems.length > 0) return { status: 'blocked', problems: applyProblems };
  if (!result.bytes || result.bytes.length === 0) {
    return { status: 'failed', message: 'The engine did not produce a PDF file.' };
  }

  let pageCount: number;
  try {
    pageCount = await input.countPages(result.bytes);
  } catch {
    return {
      status: 'failed',
      message: 'The exported file could not be opened for verification, so it was not saved.',
    };
  }
  if (pageCount !== input.expectedPageCount) {
    return {
      status: 'failed',
      message: `The exported file has ${pageCount} pages instead of ${input.expectedPageCount}, so it was not saved.`,
    };
  }
  return {
    status: 'ok',
    bytes: result.bytes,
    unchanged: false,
    warnings: result.issues.filter((i) => i.severity === 'warning'),
  };
}
