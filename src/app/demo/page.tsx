import type { Metadata } from 'next';
import DemoSimulation from '@/components/DemoSimulation';

export const metadata: Metadata = {
  title: 'Scripted demo · OpenInterviewer',
  description:
    'Walk through a fictional three-turn qualitative interview in your browser, then inspect human passage marks, model suggestions, and citation traces with no network requests.',
};

export default function DemoPage() {
  return <DemoSimulation />;
}
