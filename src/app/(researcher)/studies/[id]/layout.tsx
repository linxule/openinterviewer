import { StudyProvider } from '@/components/shell/Study';

export default async function StudyLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StudyProvider key={id} studyId={id}>{children}</StudyProvider>;
}
