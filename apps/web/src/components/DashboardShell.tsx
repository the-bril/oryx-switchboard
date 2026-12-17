"use client";

import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  Gauge,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Server,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import { OryxLogo } from "@/components/OryxLogo";
import { Skeleton } from "@/components/Skeleton";
import { gatewayFetch, getSessionToken, setSessionToken } from "@/lib/gateway";

interface AuthUser {
  email: string;
  name: string;
}

// Module-level auth cache so navigating between dashboard pages doesn't reset to a full-screen loading flash
let cachedAuthUser: AuthUser | null = null;
let cachedAuthToken: string | null = null;
let inflightAuthCheck: Promise<AuthUser> | null = null;

function readInitialTheme(): "dark" | "light" {
  if (typeof window === "undefined") return "light";
  const saved = window.localStorage.getItem("oryx_theme");
  return saved === "dark" ? "dark" : "light";
}

function readInitialCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem("oryx_sidebar_collapsed") === "true";
}

const NAV_ITEMS = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/providers", label: "Antigravity", icon: Server },
  { href: "/combos", label: "Combos", icon: Layers },
  { href: "/quota", label: "Quota Tracker", icon: Gauge },
  { href: "/models", label: "Models", icon: Boxes },
  { href: "/keys", label: "API Keys", icon: KeyRound },
  { href: "/cli-tools", label: "CLI Tools", icon: Plug },
  { href: "/usage", label: "Usage", icon: BarChart3 },
  { href: "/playground", label: "Playground", icon: Terminal },
  { href: "/translator", label: "Translator", icon: ArrowLeftRight },
  { href: "/logs", label: "Request Logs", icon: Activity },
  { href: "/skills", label: "Skills & Saver", icon: Sparkles },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState<boolean>(false);
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [themeLoaded, setThemeLoaded] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setTheme(readInitialTheme());
    setThemeLoaded(true);
    setCollapsed(readInitialCollapsed());
    const token = getSessionToken();
    if (token && cachedAuthToken === token && cachedAuthUser) {
      setUser(cachedAuthUser);
      setReady(true);
    }
  }, []);

  const hasVerifiedCache =
    typeof window !== "undefined" &&
    Boolean(getSessionToken() && cachedAuthToken === getSessionToken() && cachedAuthUser);
  const effectiveReady = ready || hasVerifiedCache;
  const effectiveUser = user ?? (hasVerifiedCache ? cachedAuthUser : null);

  useEffect(() => {
    if (!themeLoaded) return;
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme, themeLoaded]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    const token = getSessionToken();
    if (!token) {
      cachedAuthUser = null;
      cachedAuthToken = null;
      router.replace("/login");
      return;
    }

    if (cachedAuthToken === token && cachedAuthUser) {
      setUser(cachedAuthUser);
      setReady(true);
      return;
    }

    let cancelled = false;
    if (!inflightAuthCheck || cachedAuthToken !== token) {
      cachedAuthToken = token;
      inflightAuthCheck = gatewayFetch<{ user: AuthUser }>("/auth/me")
        .then((res) => {
          cachedAuthUser = res.user;
          return res.user;
        })
        .finally(() => {
          inflightAuthCheck = null;
        });
    }

    inflightAuthCheck
      .then((verifiedUser) => {
        if (cancelled) return;
        setUser(verifiedUser);
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        cachedAuthUser = null;
        cachedAuthToken = null;
        setSessionToken(null);
        router.replace("/login");
      });

    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    window.localStorage.setItem("oryx_theme", next);
    document.documentElement.classList.toggle("dark", next === "dark");
  };

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem("oryx_sidebar_collapsed", String(next));
      return next;
    });
  };

  const handleLogout = async () => {
    try {
      await gatewayFetch("/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    cachedAuthUser = null;
    cachedAuthToken = null;
    setSessionToken(null);
    router.replace("/login");
  };

  if (!effectiveReady) {
    return (
      <div className="min-h-screen w-full bg-[var(--bg)] flex flex-col md:flex-row">
        <aside className="hidden md:flex w-64 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] p-4 space-y-6">
          <div className="flex items-center gap-2.5 px-1">
            <Skeleton className="h-8 w-8 rounded-xl" />
            <Skeleton className="h-4 w-28" />
          </div>
          <div className="space-y-2">
            {Array.from({ length: 9 }).map((_, idx) => (
              <Skeleton key={idx} className="h-9 w-full rounded-full" />
            ))}
          </div>
        </aside>
        <main className="flex-1 min-w-0 p-3.5 sm:p-5 md:p-7 lg:p-8 space-y-5 sm:space-y-6">
          <div className="space-y-2">
            <Skeleton className="h-8 w-44" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <Skeleton key={idx} className="h-32 rounded-3xl" />
            ))}
          </div>
          <Skeleton className="h-64 w-full rounded-3xl" />
        </main>
      </div>
    );
  }

  const sidebarBody = (isCollapsed: boolean, isMobile = false) => (
    <div className="flex h-full flex-col justify-between overflow-y-auto overscroll-contain">
      <div>
        <div
          className={`h-16 flex items-center ${
            isCollapsed ? "justify-center px-2" : "justify-between px-4"
          }`}
        >
          {!isCollapsed && (
            <Link href="/" className="flex items-center gap-2.5 font-bold tracking-tight text-sm min-w-0">
              <OryxLogo className="h-8 w-8 shrink-0" />
              <span className="truncate">ORYX ROUTER</span>
            </Link>
          )}

          <div className="flex items-center gap-1.5">
            {!isCollapsed && (
              <button
                type="button"
                onClick={toggleTheme}
                className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center transition-colors"
                title="Toggle theme"
              >
                {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            )}

            {isMobile ? (
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center transition-colors"
                title="Close sidebar"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleCollapsed}
                className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center transition-colors"
                title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              >
                {isCollapsed ? (
                  <PanelLeftOpen className="w-4 h-4" />
                ) : (
                  <PanelLeftClose className="w-4 h-4" />
                )}
              </button>
            )}
          </div>
        </div>

        <nav className="px-3 pb-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const active = pathname === item.href;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                title={isCollapsed ? item.label : undefined}
                className={`flex items-center rounded-full text-sm transition-all ${
                  isCollapsed ? "justify-center h-10 w-10 mx-auto" : "gap-3 px-4 py-2.5"
                } ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-elevated)]"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!isCollapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="p-3 border-t border-[var(--border)] space-y-2.5">
        {isCollapsed && (
          <button
            type="button"
            onClick={toggleTheme}
            className="mx-auto h-9 w-9 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center transition-colors"
            title="Toggle theme"
          >
            {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        )}

        {!isCollapsed && (
          <div className="px-2 space-y-0.5">
            <div className="text-xs font-semibold truncate">{effectiveUser?.name}</div>
            <div className="text-[11px] text-[var(--text-muted)] truncate">{effectiveUser?.email}</div>
          </div>
        )}

        <button
          type="button"
          onClick={handleLogout}
          title={isCollapsed ? "Sign out" : undefined}
          className={`flex items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-elevated)] transition-colors ${
            isCollapsed ? "mx-auto h-9 w-9" : "w-full gap-2 px-4 py-2 text-xs font-medium"
          }`}
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" />
          {!isCollapsed && <span>Sign out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full bg-[var(--bg)] flex flex-col md:flex-row">
      {/* Mobile top bar */}
      <header className="md:hidden h-14 px-4 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="h-9 w-9 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text)] flex items-center justify-center"
            title="Open navigation"
          >
            <Menu className="w-4 h-4" />
          </button>
          <Link href="/" className="flex items-center gap-2 font-bold tracking-tight text-sm">
            <OryxLogo className="h-7 w-7 shrink-0" />
            <span>ORYX ROUTER</span>
          </Link>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          className="h-9 w-9 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center"
          title="Toggle theme"
        >
          {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>
      </header>

      {/* Mobile slide-over sidebar via Headless UI Dialog */}
      <Dialog open={mobileOpen} onClose={setMobileOpen} className="relative z-50 md:hidden">
        <DialogBackdrop
          transition
          className="fixed inset-0 bg-black/30 backdrop-blur-[1px] transition-opacity duration-200 ease-out data-closed:opacity-0"
        />
        <div className="fixed inset-0 flex">
          <DialogPanel
            transition
            className="w-68 max-w-[85vw] bg-[var(--surface)] border-r border-[var(--border)] h-full shadow-2xl transition-transform duration-200 ease-out data-closed:-translate-x-full"
          >
            {sidebarBody(false, true)}
          </DialogPanel>
        </div>
      </Dialog>

      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden md:flex shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] sticky top-0 h-screen transition-[width] duration-200 ease-out ${
          collapsed ? "w-[74px]" : "w-64"
        }`}
      >
        {sidebarBody(collapsed)}
      </aside>

      <main className="flex-1 min-w-0 p-3.5 sm:p-5 md:p-7 lg:p-8">{children}</main>
    </div>
  );
}
