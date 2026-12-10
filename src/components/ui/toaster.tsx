'use client';

import * as React from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToastStore, type ToastItem } from '@/stores/toast';

const ICONS = {
  default: Info,
  success: CheckCircle2,
  destructive: XCircle,
} as const;

function ToastView({ item }: Readonly<{ item: ToastItem }>) {
  const dismiss = useToastStore((s) => s.dismiss);
  const Icon = ICONS[item.variant];
  return (
    <ToastPrimitive.Root
      duration={item.duration}
      onOpenChange={(open) => { if (!open) dismiss(item.id); }}
      className={cn(
        'pointer-events-auto relative flex w-full items-start gap-3 rounded-md border bg-background p-4 pr-9 shadow-lg',
        'data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-4 data-[state=open]:fade-in-0',
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
        'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=end]:animate-out',
        item.variant === 'destructive' && 'border-destructive/50',
        item.variant === 'success' && 'border-green-600/40',
      )}
    >
      <Icon
        className={cn(
          'mt-0.5 h-5 w-5 flex-shrink-0',
          item.variant === 'destructive' && 'text-destructive',
          item.variant === 'success' && 'text-green-600 dark:text-green-400',
          item.variant === 'default' && 'text-muted-foreground',
        )}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <ToastPrimitive.Title className="text-sm font-semibold">{item.title}</ToastPrimitive.Title>
        {item.description && (
          <ToastPrimitive.Description className="text-sm text-muted-foreground">{item.description}</ToastPrimitive.Description>
        )}
        {item.lines && item.lines.length > 0 && (
          <ul className="space-y-0.5 text-xs">
            {item.lines.map((line, i) => (
              <li
                key={`${i}-${line.text}`}
                className={cn(
                  'break-words',
                  line.ok === true && 'text-green-700 dark:text-green-400',
                  line.ok === false && 'text-destructive',
                )}
              >
                {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <ToastPrimitive.Close
        aria-label="Close"
        className="absolute right-2 top-2 rounded-sm p-1 text-muted-foreground opacity-70 hover:opacity-100"
      >
        <X className="h-4 w-4" />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  );
}

/** Renders the toast queue (bottom-right). Mount once, in the dashboard layout. */
export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  return (
    <ToastPrimitive.Provider swipeDirection="right">
      {toasts.map((t) => <ToastView key={t.id} item={t} />)}
      <ToastPrimitive.Viewport className="fixed bottom-4 right-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 outline-none" />
    </ToastPrimitive.Provider>
  );
}
