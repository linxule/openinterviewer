import InterviewDetail from '@/components/InterviewDetail';

interface InterviewDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ studyId?: string; turn?: string }>;
}

export default async function InterviewDetailPage({ params, searchParams }: InterviewDetailPageProps) {
  const { id } = await params;
  const query = await searchParams;

  return <InterviewDetail interviewId={id} studyId={query.studyId} turn={query.turn} />;
}
