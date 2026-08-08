"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Chat" },
  { href: "/data", label: "Data Explorer" },
  { href: "/feedback", label: "Feedback" },
  { href: "/changelog", label: "Changelog" },
];

export function Nav() {
  const pathname = usePathname();
  const isDev = process.env.NEXT_PUBLIC_DEV_MODE === "true";

  if (!isDev) {
    return null;
  }

  return (
    <header className='flex items-center justify-between border-b border-border bg-surface px-5 h-14 shrink-0'>
      <Link href='/' className='flex items-center gap-2'>
        <span className='grid place-items-center w-7 h-7 rounded-lg bg-accent text-white text-sm'>
          ⚡
        </span>
        <span className='font-semibold tracking-tight'>One Report</span>
      </Link>
      <nav className='flex items-center gap-1'>
        {LINKS.map((l) => {
          const active =
            l.href === "/" ? pathname === "/" : pathname.startsWith(l.href);
          return (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                active
                  ? "bg-accent-soft text-accent"
                  : "text-muted hover:text-foreground hover:bg-background"
              }`}
            >
              {l.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
