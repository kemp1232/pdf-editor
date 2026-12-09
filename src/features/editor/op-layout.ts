/**
 * Measures edited and added text through the engine (planFont + measure), so the UI can
 * draw selection boxes and handles around text the engine will write. Results are cached
 * per engine document and request.
 */
import { layoutLines } from '@/lib/pdf/engine/layout';
import type { EngineDocument, FontPlan, GlyphSpan, TextStyle } from '@/lib/pdf/engine/types';
import type { TextMetrics } from './edit-geometry';
import type { TextBox } from './edit-ops';

export interface MeasuredText {
  plan: FontPlan;
  metrics: TextMetrics;
}

export interface MeasureRequest {
  pageIndex: number;
  /** Original glyphs (replace) or null (added text). */
  spans: GlyphSpan[] | null;
  text: string;
  style: TextStyle;
  box?: TextBox;
}

export function measureKey(request: MeasureRequest): string {
  return JSON.stringify([
    request.pageIndex,
    request.spans,
    request.text,
    request.style,
    request.box ?? null,
  ]);
}

const caches = new WeakMap<EngineDocument, Map<string, Promise<MeasuredText>>>();

/** Measures `request` (cached). Wrapped text is laid out with the engine's line breaker. */
export function measureText(
  engine: EngineDocument,
  request: MeasureRequest,
): Promise<MeasuredText> {
  let cache = caches.get(engine);
  if (!cache) {
    cache = new Map();
    caches.set(engine, cache);
  }
  const key = measureKey(request);
  let result = cache.get(key);
  if (!result) {
    result = runMeasure(engine, request);
    const store = cache;
    result.catch(() => store.delete(key));
    cache.set(key, result);
  }
  return result;
}

async function runMeasure(engine: EngineDocument, request: MeasureRequest): Promise<MeasuredText> {
  const { pageIndex, spans, text, style, box } = request;
  const plan = await engine.planFont(pageIndex, spans, text, style);
  if (plan.missing && plan.missing.length > 0) {
    // Nothing can draw this text: keep an estimate; the editor shows the reason.
    return {
      plan,
      metrics: {
        size: style.size,
        lines: text.split('\n').length,
        width: box?.width ?? text.length * style.size * 0.5,
        ascent: style.size * 0.8,
        descent: style.size * -0.2,
      },
    };
  }
  // A replacement keeps the original run's Tc / Tw / Tz on export: measure with them.
  const target = spans && spans.length > 0 ? { pageIndex, spans } : null;
  const whole = await engine.measure(text, style, plan, target);
  if (!box?.wrap) {
    return {
      plan,
      metrics: {
        size: style.size,
        lines: text.split('\n').length,
        width: whole.width,
        ascent: whole.ascent,
        descent: whole.descent,
      },
    };
  }
  // Wrapped text: line breaks follow the engine's greedy breaker with per-character
  // widths (kerning ignored), which is close enough for the on-screen box.
  const chars = [...new Set([...text.replace(/\n/g, '')])];
  const widths = new Map<string, number>();
  await Promise.all(
    chars.map(async (c) => widths.set(c, (await engine.measure(c, style, plan, target)).width)),
  );
  const approx = (s: string) => [...s].reduce((sum, c) => sum + (widths.get(c) ?? 0), 0);
  const lines = layoutLines(text, box.width, approx);
  return {
    plan,
    metrics: {
      size: style.size,
      lines: lines.length,
      width: box.width,
      ascent: whole.ascent,
      descent: whole.descent,
    },
  };
}
