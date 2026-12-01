'use client';

import { InstallationPage, useInstallationPort } from '@/components/installation';

export default function InstallationRoutePage() {
  const port = useInstallationPort();
  return <InstallationPage port={port} />;
}
