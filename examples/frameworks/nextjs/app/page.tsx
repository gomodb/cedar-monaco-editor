'use client';

import dynamic from 'next/dynamic';

const EditorShell = dynamic(() => import('../components/EditorShell'), {
  ssr: false,
  loading: () => <p>Loading editor…</p>,
});

export default function Page() {
  return (
    <main>
      <h1>Cedar Monaco Editor — Next.js smoke</h1>
      <EditorShell />
    </main>
  );
}
