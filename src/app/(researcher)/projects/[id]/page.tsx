'use client';

import { use } from 'react';
import { ProjectPage, usePeoplePort } from '@/components/people';

export default function ProjectRoutePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const port = usePeoplePort();
  return <ProjectPage projectId={id} port={port} />;
}
