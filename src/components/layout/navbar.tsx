"use client";

import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { Sparkles, Plus, LogOut, User as UserIcon, Menu, BookOpen, Users, Shield, Bot, Lightbulb, Moon, Sun, MessageSquarePlus, Settings } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationBell } from "./notification-bell";
import { FeedbackDialog } from "./feedback-dialog";
import { BoardSwitcher } from "./board-switcher";
import { GlobalSearch, GlobalSearchBox, GlobalSearchIconButton, type OpenResult } from "./global-search";
import { useUser } from "@/hooks/use-user";
import { createClient } from "@/lib/supabase/client";
import { useState, useEffect, useTransition, type ReactNode } from "react";
import { getInitials } from "@/lib/utils";

/**
 * A top-bar link for signed-in users. Below 1024px only its icon shows, and the
 * name appears on hover, so the bell and picture stay on screen.
 */
function NavLink({
  href,
  label,
  icon,
  variant,
  prefetch,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  variant?: "default" | "secondary" | "ghost";
  prefetch?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link href={href} prefetch={prefetch}>
          <Button variant={variant} className="gap-2" aria-label={label}>
            {icon}
            <span className="hidden lg:inline">{label}</span>
          </Button>
        </Link>
      </TooltipTrigger>
      <TooltipContent className="lg:hidden">{label}</TooltipContent>
    </Tooltip>
  );
}

export function Navbar() {
  const { user, loading } = useUser();
  const router = useRouter();
  const pathname = usePathname();
  const { theme, setTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // The bar stays on screen through page changes, so it can show the wait.
  const [isOpening, startOpening] = useTransition();
  const [openingLabel, setOpeningLabel] = useState("");
  const opening = isOpening ? openingLabel : null;

  const openResult: OpenResult = (href, label) => {
    setOpeningLabel(label);
    startOpening(() => router.push(href));
  };

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(href + "/");

  // Close mobile menu on route change (e.g. browser back/forward)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- close the mobile menu on route change (e.g. browser back/forward)
    setMobileMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset admin flag when the authenticated user changes
    if (!user) { setIsAdmin(false); return; }
    const supabase = createClient();
    supabase
      .from("users")
      .select("is_admin")
      .eq("id", user.id)
      .single()
      .then(({ data }) => setIsAdmin(data?.is_admin ?? false));
  }, [user?.id]);

  const handleSignOut = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  };

  const initials = getInitials(
    user?.user_metadata?.full_name,
    user?.email?.[0]?.toUpperCase() ?? "?"
  );

  return (
    <nav className="sticky top-0 z-50 border-b border-border bg-background/80 backdrop-blur-sm">
      <div className="px-4 sm:px-6 lg:px-8">
        <div className="flex h-16 items-center justify-between">
          {/* Logo */}
          <div className="flex items-center gap-3">
            <Tooltip>
              <TooltipTrigger asChild>
                <Link href={user ? "/dashboard" : "/"} className="flex items-center gap-2">
                  <Sparkles className="h-6 w-6 text-primary" />
                  <span className="text-xl font-bold">VibeCodes</span>
                </Link>
              </TooltipTrigger>
              <TooltipContent>{user ? "Dashboard" : "Home"}</TooltipContent>
            </Tooltip>

            {user && <BoardSwitcher />}
          </div>

          {user && (
            <div className="hidden min-w-0 flex-1 justify-center px-4 xl:flex">
              <GlobalSearchBox opening={opening} onClick={() => setSearchOpen(true)} />
            </div>
          )}

          {/* Desktop nav */}
          <div className={`hidden items-center md:flex ${user ? "gap-1 xl:gap-4" : "gap-4"}`}>
            {user ? (
              <>
                <NavLink
                  href="/ideas"
                  label="Ideas"
                  icon={<Lightbulb className="h-4 w-4 text-amber-400" />}
                  variant={isActive("/ideas") ? "secondary" : "ghost"}
                />
                <NavLink
                  href="/agents"
                  label="Agents"
                  icon={<Bot className="h-4 w-4 text-emerald-400" />}
                  variant={isActive("/agents") ? "secondary" : "ghost"}
                />
                {isAdmin && (
                  <NavLink
                    href="/admin"
                    prefetch={false}
                    label="Admin"
                    icon={<Shield className="h-4 w-4 text-violet-400" />}
                    variant={isActive("/admin") ? "secondary" : "ghost"}
                  />
                )}
                <NavLink
                  href="/guide"
                  prefetch={false}
                  label="Guide"
                  icon={<BookOpen className="h-4 w-4 text-cyan-400" />}
                  variant={isActive("/guide") ? "secondary" : "ghost"}
                />
                <NavLink href="/ideas/new" label="New Idea" icon={<Plus className="h-4 w-4" />} />
                <GlobalSearchIconButton
                  showHint
                  opening={opening}
                  className="hidden md:inline-flex xl:hidden"
                  onClick={() => setSearchOpen(true)}
                />
              </>
            ) : (
              <Link href="/guide" prefetch={false}>
                <Button variant={isActive("/guide") ? "secondary" : "ghost"} className="gap-2">
                  <BookOpen className="h-4 w-4 text-cyan-400" />
                  Guide
                </Button>
              </Link>
            )}
            {user && <NotificationBell />}
            {loading ? (
              <div className="h-8 w-8 animate-pulse rounded-full bg-muted" />
            ) : user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    className="relative h-8 w-8 rounded-full"
                    data-testid="user-menu-trigger"
                  >
                    <Avatar className="h-8 w-8">
                      <AvatarImage
                        src={user.user_metadata?.avatar_url}
                        alt={user.user_metadata?.full_name ?? "User"}
                      />
                      <AvatarFallback>{initials}</AvatarFallback>
                    </Avatar>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <div className="flex items-center gap-2 p-2">
                    <div className="flex flex-col space-y-1">
                      <p className="text-sm font-medium">
                        {user.user_metadata?.full_name ?? "User"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {user.email}
                      </p>
                    </div>
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link
                      href={`/profile/${user.id}`}
                      className="flex items-center gap-2"
                    >
                      <UserIcon className="h-4 w-4" />
                      Profile
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link
                      href="/members"
                      className="flex items-center gap-2"
                    >
                      <Users className="h-4 w-4" />
                      Members
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link
                      href="/settings"
                      className="flex items-center gap-2"
                    >
                      <Settings className="h-4 w-4" />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                    className="flex items-center gap-2"
                  >
                    <Sun className="h-4 w-4 dark:hidden" />
                    <Moon className="hidden h-4 w-4 dark:block" />
                    Toggle Theme
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setFeedbackOpen(true)}
                    className="flex items-center gap-2"
                  >
                    <MessageSquarePlus className="h-4 w-4" />
                    Send Feedback
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={handleSignOut}
                    className="flex items-center gap-2 text-destructive"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <div className="flex items-center gap-2">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                    >
                      <Sun className="h-5 w-5 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
                      <Moon className="absolute h-5 w-5 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
                      <span className="sr-only">Toggle theme</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Toggle theme</TooltipContent>
                </Tooltip>
                <Link href="/login">
                  <Button variant="ghost">Log In</Button>
                </Link>
                <Link href="/signup">
                  <Button>Sign Up</Button>
                </Link>
              </div>
            )}
          </div>

          {/* Mobile menu button */}
          <div className="flex items-center gap-2 md:hidden">
            {user && <GlobalSearchIconButton opening={opening} onClick={() => setSearchOpen(true)} />}
            {user && <NotificationBell />}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Open navigation menu"
                  onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                >
                  <Menu className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Menu</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Mobile menu */}
        {mobileMenuOpen && (
          <div className="border-t border-border py-4 md:hidden">
            <div className="flex flex-col gap-2">
              {loading ? (
                <div className="flex flex-col gap-2 py-2">
                  <div className="h-9 animate-pulse rounded-md bg-muted" />
                  <div className="h-9 animate-pulse rounded-md bg-muted" />
                  <div className="h-9 animate-pulse rounded-md bg-muted" />
                </div>
              ) : user ? (
                <>
                  <Link
                    href="/dashboard"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/dashboard") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <Sparkles className="h-4 w-4 text-primary" />
                      Dashboard
                    </Button>
                  </Link>
                  <Link
                    href="/ideas"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/ideas") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <Lightbulb className="h-4 w-4 text-amber-400" />
                      Ideas
                    </Button>
                  </Link>
                  <Link
                    href="/agents"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/agents") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <Bot className="h-4 w-4 text-emerald-400" />
                      Agents
                    </Button>
                  </Link>
                  <Link
                    href="/ideas/new"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button className="w-full justify-start gap-2">
                      <Plus className="h-4 w-4" />
                      New Idea
                    </Button>
                  </Link>
                  {isAdmin && (
                    <Link
                      href="/admin"
                      onClick={() => setMobileMenuOpen(false)}
                    >
                      <Button variant={isActive("/admin") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                        <Shield className="h-4 w-4 text-violet-400" />
                        Admin
                      </Button>
                    </Link>
                  )}
                  <Link
                    href="/guide"
                    prefetch={false}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/guide") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <BookOpen className="h-4 w-4 text-cyan-400" />
                      Guide
                    </Button>
                  </Link>
                  <div className="my-1 border-t border-border" />
                  <Link
                    href={`/profile/${user.id}`}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive(`/profile/${user.id}`) ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <UserIcon className="h-4 w-4" />
                      Profile
                    </Button>
                  </Link>
                  <Link
                    href="/members"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/members") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <Users className="h-4 w-4" />
                      Members
                    </Button>
                  </Link>
                  <Link
                    href="/settings"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <Button variant={isActive("/settings") ? "secondary" : "ghost"} className="w-full justify-start gap-2">
                      <Settings className="h-4 w-4" />
                      Settings
                    </Button>
                  </Link>
                  <Button
                    variant="ghost"
                    onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                    className="w-full justify-start gap-2"
                  >
                    <Sun className="h-4 w-4 dark:hidden" />
                    <Moon className="hidden h-4 w-4 dark:block" />
                    Toggle Theme
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      setFeedbackOpen(true);
                    }}
                    className="w-full justify-start gap-2"
                  >
                    <MessageSquarePlus className="h-4 w-4" />
                    Send Feedback
                  </Button>
                  <div className="my-1 border-t border-border" />
                  <Button
                    variant="ghost"
                    onClick={handleSignOut}
                    className="w-full justify-start gap-2 text-destructive"
                  >
                    <LogOut className="h-4 w-4" />
                    Sign Out
                  </Button>
                </>
              ) : (
                <>
                  <Link href="/guide" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="ghost" className="w-full justify-start gap-2">
                      <BookOpen className="h-4 w-4 text-cyan-400" />
                      Guide
                    </Button>
                  </Link>
                  <Button
                    variant="ghost"
                    onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                    className="w-full justify-start gap-2"
                  >
                    <Sun className="h-4 w-4 dark:hidden" />
                    <Moon className="hidden h-4 w-4 dark:block" />
                    Toggle Theme
                  </Button>
                  <div className="my-1 border-t border-border" />
                  <Link href="/login" onClick={() => setMobileMenuOpen(false)}>
                    <Button variant="ghost" className="w-full">
                      Log In
                    </Button>
                  </Link>
                  <Link href="/signup" onClick={() => setMobileMenuOpen(false)}>
                    <Button className="w-full">Sign Up</Button>
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Feedback dialog (controlled from dropdown/mobile menu) */}
      {user && <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} />}
      {user && (
        <>
          <span role="status" className="sr-only">
            {opening}
          </span>
          <GlobalSearch
            userId={user.id}
            open={searchOpen}
            onOpenChange={setSearchOpen}
            onOpenResult={openResult}
          />
        </>
      )}
    </nav>
  );
}
