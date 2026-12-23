import type { ReactNode } from 'react';

export const metadata = {
  title: 'Cedar Monaco Editor — Next.js smoke',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
