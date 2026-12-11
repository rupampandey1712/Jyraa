import { ClientComponents } from '@/app/ClientComponents';
import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import './globals.css';

export const metadata = {
  title: 'ZYRAA',
  description: 'A project management and issue tracking system',
};

/**
 * The type stack is Segoe UI, set in globals.css, so the portal matches Azure
 * DevOps on Windows and falls back to the platform UI face elsewhere. No webfont
 * is loaded: the ambient gradient backdrop it used to sit on is gone too, since
 * ADO surfaces are flat.
 */
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // The boot script sets data-theme before React hydrates, so the attribute differs from the server render by design.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <ClientComponents>{children}</ClientComponents>
      </body>
    </html>
  );
}
