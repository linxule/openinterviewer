import { Disclosure } from '@/components/ui';

export function DemoDisclosure({ mayaReading = false }: { mayaReading?: boolean }) {
  return (
    <aside aria-label="Demo disclosure" className="max-w-measure">
      <Disclosure title="Scripted demo" data-testid={mayaReading ? 'demo-insight-disclosure' : undefined}>
        {mayaReading
          ? 'Maya is fictional. No model analyzed Maya or wrote this reading. The starting records are pre-written, and your changes stay in this tab until you refresh.'
          : 'Maya is fictional. The questions, answers, passages, and readings are pre-written. Both sides run in browser memory. Nothing is sent or kept after a refresh.'}
      </Disclosure>
    </aside>
  );
}
