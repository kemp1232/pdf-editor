/**
 * Message protocol between the main thread (client.ts) and the engine Web Worker
 * (src/workers/engine.worker.ts). Requests carry an id; every request gets exactly one
 * response with the same id. Byte arrays are moved with transferables, never copied twice.
 */
import {
  EngineError,
  type ApplyResult,
  type DocumentInfo,
  type EditOperation,
  type EngineDocument,
  type EngineErrorCode,
  type FontPlan,
  type GlyphSpan,
  type MeasureTarget,
  type OpIssue,
  type PageTextModel,
  type TextStyle,
} from './types';

export type EngineRequest =
  | { id: number; method: 'open'; bytes: Uint8Array; fontBaseUrl: string }
  | { id: number; method: 'extractPage'; pageIndex: number }
  | {
      id: number;
      method: 'planFont';
      pageIndex: number;
      spans: GlyphSpan[] | null;
      text: string;
      style: TextStyle;
    }
  | {
      id: number;
      method: 'measure';
      text: string;
      style: TextStyle;
      plan: FontPlan;
      target: MeasureTarget | null;
    }
  | { id: number; method: 'validate'; ops: EditOperation[] }
  | { id: number; method: 'apply'; ops: EditOperation[] }
  | { id: number; method: 'dispose' };

export type EngineMethod = EngineRequest['method'];

export interface EngineResults {
  open: DocumentInfo;
  extractPage: PageTextModel;
  planFont: FontPlan;
  measure: { width: number; ascent: number; descent: number };
  validate: OpIssue[];
  apply: ApplyResult;
  dispose: null;
}

export interface SerializedError {
  name: string;
  message: string;
  code?: EngineErrorCode;
}

export type EngineResponse =
  { id: number; ok: true; result: unknown } | { id: number; ok: false; error: SerializedError };

export function serializeError(error: unknown): SerializedError {
  if (error instanceof EngineError) {
    return { name: 'EngineError', message: error.message, code: error.code };
  }
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: 'Error', message: 'The PDF engine failed unexpectedly.' };
}

export function deserializeError(error: SerializedError): Error {
  if (error.name === 'EngineError' && error.code) return new EngineError(error.code, error.message);
  const result = new Error(error.message);
  result.name = error.name;
  return result;
}

export type OpenEngine = (bytes: Uint8Array, fontBaseUrl: string) => Promise<EngineDocument>;

export interface HandledResponse {
  response: EngineResponse;
  transfer: Transferable[];
}

/**
 * Worker-side request handler. Holds at most one open document; opening another one
 * disposes the previous document first.
 */
export function createEngineRequestHandler(openEngine: OpenEngine) {
  let doc: EngineDocument | null = null;

  function requireDoc(): EngineDocument {
    if (!doc) throw new Error('No document is open in the PDF engine.');
    return doc;
  }

  async function run(
    request: EngineRequest,
  ): Promise<{ result: unknown; transfer: Transferable[] }> {
    switch (request.method) {
      case 'open': {
        doc?.dispose();
        doc = null;
        doc = await openEngine(request.bytes, request.fontBaseUrl);
        return { result: doc.info, transfer: [] };
      }
      case 'extractPage':
        return { result: await requireDoc().extractPage(request.pageIndex), transfer: [] };
      case 'planFont':
        return {
          result: await requireDoc().planFont(
            request.pageIndex,
            request.spans,
            request.text,
            request.style,
          ),
          transfer: [],
        };
      case 'measure':
        return {
          result: await requireDoc().measure(
            request.text,
            request.style,
            request.plan,
            request.target,
          ),
          transfer: [],
        };
      case 'validate':
        return { result: await requireDoc().validate(request.ops), transfer: [] };
      case 'apply': {
        const result = await requireDoc().apply(request.ops);
        return { result, transfer: result.bytes ? [result.bytes.buffer as ArrayBuffer] : [] };
      }
      case 'dispose':
        doc?.dispose();
        doc = null;
        return { result: null, transfer: [] };
    }
  }

  return {
    async handle(request: EngineRequest): Promise<HandledResponse> {
      try {
        const { result, transfer } = await run(request);
        return { response: { id: request.id, ok: true, result }, transfer };
      } catch (error) {
        return {
          response: { id: request.id, ok: false, error: serializeError(error) },
          transfer: [],
        };
      }
    },
  };
}
