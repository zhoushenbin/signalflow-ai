import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'SignalFlow AI — Multi-Tenant B2B Signal Intelligence',
  description:
    'Multi-tenant B2B buying-signal monitor, transactional PostgreSQL job queue, credit guardrails, and human-in-the-loop AI triage.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
