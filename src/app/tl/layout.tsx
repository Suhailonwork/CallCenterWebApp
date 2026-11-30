import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/session';
import { ConsoleShell } from '@/components/ConsoleShell';

export default async function TeamLeadLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.role !== 'tl') redirect('/');

  return (
    <ConsoleShell
      roleLabel="Team Lead Console"
      userName={user.name}
      nav={[
        { href: '/tl/dashboard', label: 'Dashboard' },
        { href: '/tl/search', label: 'Customer Search' },
        { href: '/tl/campaigns', label: 'Campaigns' },
        { href: '/tl/dialer', label: 'Live Dialer' },
        { href: '/tl/breaks', label: 'Break Requests' },
        { href: '/tl/logins', label: 'Logins' },
      ]}
    >
      {children}
    </ConsoleShell>
  );
}
