import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useEditorStore } from '@/stores/editor-store';
import { GRANULARITIES, type Granularity } from './text-units';

const LABELS: Record<Granularity, string> = { word: 'Word', line: 'Line', block: 'Block' };

/** Picks whether hover and click select words, lines or blocks. */
export function GranularityControl() {
  const granularity = useEditorStore((s) => s.granularity);
  const setGranularity = useEditorStore((s) => s.setGranularity);

  return (
    <div
      role="group"
      aria-label="Selection granularity"
      className="flex items-center rounded-md border border-neutral-200 p-0.5"
    >
      {GRANULARITIES.map((g) => (
        <Button
          key={g}
          variant="ghost"
          size="sm"
          data-testid={`granularity-${g}`}
          aria-pressed={granularity === g}
          title={`Select by ${LABELS[g].toLowerCase()}`}
          className={cn('h-7 px-2.5', granularity === g && 'bg-neutral-100 text-neutral-900')}
          onClick={() => setGranularity(g)}
        >
          {LABELS[g]}
        </Button>
      ))}
    </div>
  );
}
