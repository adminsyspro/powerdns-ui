'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Globe,
  Server,
  FileText,
  Users,
  Users2,
  Settings,
  LayoutDashboard,
  Shield,
  ChevronLeft,
  ChevronRight,
  Activity,
  Database,
  Layers,
  History,
  Radar,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useUIPreferencesStore, useAuthStore } from '@/stores';
import type { UserRole } from '@/types/powerdns';

// Brand icon rendered like a lucide icon (the sidebar passes className).
const CloudflareIcon = ({ className }: { className?: string }) => (
  // eslint-disable-next-line @next/next/no-img-element
  <img src="/integrations/cloudflare-icon.svg" alt="" className={className} />
);

interface NavItem {
  title: string;
  href: string;
  icon: React.ElementType;
  badge?: string;
  requiredRole?: UserRole[];
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const navigation: NavGroup[] = [
  {
    title: 'Overview',
    items: [
      { title: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
    ],
  },
  {
    title: 'DNS Management',
    items: [
      { title: 'Zones', href: '/zones', icon: Globe },
      { title: 'NS Audit', href: '/compliance', icon: Radar, requiredRole: ['Administrator', 'Operator'] },
      { title: 'API Proxy', href: '/proxy', icon: Shield, requiredRole: ['Administrator'] },
      { title: 'Templates', href: '/templates', icon: Layers, requiredRole: ['Administrator'] },
    ],
  },
  {
    title: 'Server',
    items: [
      { title: 'Servers', href: '/servers', icon: Server, requiredRole: ['Administrator'] },
      { title: 'Statistics', href: '/statistics', icon: Activity, requiredRole: ['Administrator'] },
      { title: 'Configuration', href: '/configuration', icon: Database, requiredRole: ['Administrator'] },
    ],
  },
  {
    title: 'Administration',
    items: [
      { title: 'Users', href: '/users', icon: Users, requiredRole: ['Administrator'] },
      { title: 'Groups', href: '/groups', icon: Users2, requiredRole: ['Administrator'] },
      { title: 'Change History', href: '/history', icon: History, requiredRole: ['Administrator'] },
      { title: 'Activity Log', href: '/activity', icon: FileText, requiredRole: ['Administrator'] },
      { title: 'Settings', href: '/settings', icon: Settings, requiredRole: ['Administrator'] },
    ],
  },
  {
    title: 'Integration',
    items: [
      { title: 'Cloudflare', href: '/integrations', icon: CloudflareIcon, requiredRole: ['Administrator'] },
      ...(process.env.NEXT_PUBLIC_CERTS_ENABLED === 'true'
        ? [{ title: 'SSL Certificates', href: '/certificates', icon: ShieldCheck, requiredRole: ['Administrator'] as UserRole[] }]
        : []),
    ],
  },
];

export function Sidebar() {
  const pathname = usePathname();
  const { sidebarCollapsed, setSidebarCollapsed } = useUIPreferencesStore();
  const { user } = useAuthStore();

  // Cloudflare list syncs needing attention (auto lists pending or in error); admins only, silent on errors.
  const [cfAlerts, setCfAlerts] = React.useState(0);
  const isAdmin = user?.role === 'Administrator';
  React.useEffect(() => {
    if (!isAdmin) { setCfAlerts(0); return; }
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/cf-waf/alerts');
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && typeof data.count === 'number') setCfAlerts(data.count);
      } catch {
        // network error: keep the last value, show nothing new
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isAdmin]);

  return (
    <TooltipProvider delayDuration={0}>
      <aside
        className={cn(
          'relative flex h-screen flex-col border-r border-slate-700 dark:border-border bg-slate-900 text-slate-100 dark:bg-card dark:text-card-foreground transition-all duration-300',
          sidebarCollapsed ? 'w-16' : 'w-64'
        )}
      >
        {/* Logo */}
        <div className="flex h-16 items-center justify-between border-b border-slate-700 dark:border-border px-4">
          {!sidebarCollapsed && (
            <Link href="/dashboard" className="flex items-center gap-2">
              <img src="/powerdns-logo.png" alt="PowerDNS" className="h-8" />
              <span className="font-semibold">PowerDNS-UI</span>
            </Link>
          )}
          {sidebarCollapsed && (
            <Link href="/dashboard" className="mx-auto">
              <img src="/powerdns-logo.png" alt="PowerDNS" className="h-8 w-8 object-cover object-left" />
            </Link>
          )}
        </div>

        {/* Navigation */}
        <ScrollArea className="flex-1 px-3 py-4">
          <nav className="space-y-6">
            {navigation.map((group) => {
              const visibleItems = group.items.filter(
                (item) => !item.requiredRole || (user && item.requiredRole.includes(user.role))
              );
              if (visibleItems.length === 0) return null;
              return (
              <div key={group.title}>
                {!sidebarCollapsed && (
                  <h4 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-slate-400 dark:text-muted-foreground">
                    {group.title}
                  </h4>
                )}
                <div className="space-y-1">
                  {visibleItems.map((item) => {
                    const isActive = pathname === item.href || pathname?.startsWith(`${item.href}/`);
                    const Icon = item.icon;
                    const badge = item.href === '/integrations' && cfAlerts > 0 ? String(cfAlerts) : item.badge;

                    if (sidebarCollapsed) {
                      return (
                        <Tooltip key={item.href}>
                          <TooltipTrigger asChild>
                            <Link href={item.href}>
                              <Button
                                variant={isActive ? 'secondary' : 'ghost'}
                                size="icon"
                                className={cn('relative w-full text-slate-300 hover:text-white hover:bg-slate-800 dark:text-inherit dark:hover:text-inherit dark:hover:bg-accent', isActive && 'bg-slate-800 text-white dark:bg-secondary dark:text-secondary-foreground')}
                              >
                                <Icon className="h-5 w-5" />
                                {badge && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-red-500" />}
                              </Button>
                            </Link>
                          </TooltipTrigger>
                          <TooltipContent side="right">
                            {item.title}
                          </TooltipContent>
                        </Tooltip>
                      );
                    }

                    return (
                      <Link key={item.href} href={item.href}>
                        <Button
                          variant={isActive ? 'secondary' : 'ghost'}
                          className={cn(
                            'w-full justify-start text-slate-300 hover:text-white hover:bg-slate-800 dark:text-inherit dark:hover:text-inherit dark:hover:bg-accent',
                            isActive && 'bg-slate-800 text-white dark:bg-secondary dark:text-secondary-foreground'
                          )}
                        >
                          <Icon className="mr-3 h-5 w-5" />
                          {item.title}
                          {badge && (
                            <span className="ml-auto rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                              {badge}
                            </span>
                          )}
                        </Button>
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
            })}
          </nav>
        </ScrollArea>

        {/* Collapse Toggle */}
        <div className="border-t border-slate-700 dark:border-border p-3">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-center text-slate-400 hover:text-white hover:bg-slate-800 dark:text-inherit dark:hover:bg-accent"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          >
            {sidebarCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <>
                <ChevronLeft className="mr-2 h-4 w-4" />
                Collapse
              </>
            )}
          </Button>
        </div>
      </aside>
    </TooltipProvider>
  );
}
