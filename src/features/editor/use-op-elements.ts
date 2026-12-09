import { useEffect, useMemo, useState } from 'react';
import type { Point, Quad } from '@/lib/geometry/matrix';
import type {
  EngineDocument,
  FontPlan,
  PageInfo,
  PageTextModel,
  TextStyle,
} from '@/lib/pdf/engine/types';
import { useEditorStore } from '@/stores/editor-store';
import { approximateMetrics, elementQuad, type TextMetrics } from './edit-geometry';
import { effectiveStyle, isTextOp, textBaseOf, type TextBase, type TextOp } from './edit-ops';
import { measureKey, measureText, type MeasureRequest, type MeasuredText } from './op-layout';

/** An edited or added text element on a page (PDF user space). */
export interface OpElement {
  op: TextOp;
  base: TextBase | null;
  origin: Point;
  angle: number;
  style: TextStyle;
  metrics: TextMetrics;
  quad: Quad;
  /** Font plan from the engine (null until measured). */
  plan: FontPlan | null;
}

/** Position, angle, style and measuring request of a text op (null if its base is unknown). */
export function describeOp(
  op: TextOp,
  model: PageTextModel,
  pageInfo: Pick<PageInfo, 'rotate'>,
): {
  base: TextBase | null;
  origin: Point;
  angle: number;
  style: TextStyle;
  request: MeasureRequest;
} | null {
  if (op.kind === 'add') {
    return {
      base: null,
      origin: op.origin,
      angle: pageInfo.rotate,
      style: op.style,
      request: {
        pageIndex: op.pageIndex,
        spans: null,
        text: op.text,
        style: op.style,
        box: op.box,
      },
    };
  }
  const base = textBaseOf(model, op.target);
  if (!base) return null;
  const style = effectiveStyle(op, base.style);
  return {
    base,
    origin: op.origin ?? base.origin,
    angle: base.angle,
    style,
    request: { pageIndex: op.pageIndex, spans: op.target, text: op.text, style, box: op.box },
  };
}

/**
 * The text elements (replace and add operations) of a page, measured by the engine in the
 * background. Until a measurement arrives the box is estimated from the text.
 */
export function useOpElements(
  engine: EngineDocument | null,
  pageIndex: number,
  model: PageTextModel | null,
  pageInfo: PageInfo | null,
): OpElement[] {
  const ops = useEditorStore((s) => s.ops);
  const [measured, setMeasured] = useState<ReadonlyMap<string, MeasuredText>>(() => new Map());

  const described = useMemo(() => {
    if (!model || !pageInfo) return [];
    return ops.flatMap((op) => {
      if (op.pageIndex !== pageIndex || !isTextOp(op)) return [];
      const d = describeOp(op, model, pageInfo);
      return d ? [{ op, ...d, key: measureKey(d.request) }] : [];
    });
  }, [ops, pageIndex, model, pageInfo]);

  useEffect(() => {
    if (!engine) return;
    let active = true;
    for (const d of described) {
      if (measured.has(d.key)) continue;
      measureText(engine, d.request).then(
        (result) => {
          if (active) setMeasured((m) => (m.has(d.key) ? m : new Map(m).set(d.key, result)));
        },
        () => undefined,
      );
    }
    return () => {
      active = false;
    };
  }, [engine, described, measured]);

  return useMemo(
    () =>
      described.map((d) => {
        const result = measured.get(d.key);
        const metrics = result?.metrics ?? approximateMetrics(d.op.text, d.style.size, d.op.box);
        return {
          op: d.op,
          base: d.base,
          origin: d.origin,
          angle: d.angle,
          style: d.style,
          metrics,
          quad: elementQuad(d.origin, d.angle, metrics),
          plan: result?.plan ?? null,
        };
      }),
    [described, measured],
  );
}
