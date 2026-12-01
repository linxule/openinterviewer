import type { Metadata } from 'next';
import DemoSimulation from '@/components/DemoSimulation';

export const metadata: Metadata = {
  title: 'Scripted demo · OpenInterviewer',
  description:
    'Take a scripted interview as a participant, then open the same study to edit its protocol, trace readings, compare interviews, and preview files. No sign-in or API key needed.',
};

export default function DemoPage() {
  return <DemoSimulation />;
}
