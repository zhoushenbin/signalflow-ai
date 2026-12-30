import type { Metadata, Viewport } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { AppShell } from '@/components/shell/app-shell';
import { ThemeProvider } from '@/components/shell/theme-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ByokProvider } from '@/lib/client/byok-context';
import { SessionProvider } from '@/lib/client/session-context';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-inter',
  fallback: ['system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-jetbrains-mono',
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
});

export const metadata: Metadata = {
  title: 'SignalFlow AI — Multi-Tenant B2B Signal Intelligence',
  description:
    'Multi-tenant B2B buying-signal monitor, transactional PostgreSQL job queue, credit guardrails, and human-in-the-loop AI triage.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-canvas text-primary antialiased overflow-x-clip">
        <ThemeProvider>
          <TooltipProvider delayDuration={180}>
            <SessionProvider>
              <ByokProvider>
                <AppShell>{children}</AppShell>
              </ByokProvider>
            </SessionProvider>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
