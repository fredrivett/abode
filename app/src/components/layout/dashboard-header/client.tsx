"use client";

import type { LucideIcon } from "lucide-react";
import {
  ArrowUpLeft,
  Bug,
  CircleHelp,
  Command,
  DoorOpen,
  Handshake,
  LogOut,
  Moon,
  MoreVertical,
  Plus,
  Settings,
  Shield,
  Sun,
  SunMoon,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect } from "react";

import { SaveAsRoomButton } from "@/app/(app)/dashboard/_components/save-as-room-button";
import { SignOutForm } from "@/components/auth/sign-out-form";
import { UserAvatar } from "@/components/avatar/user-avatar";
import { ChecklistPopover } from "@/components/checklist";
import { SearchInput } from "@/components/search";
import { HomeHiddenControl } from "@/components/search/home-hidden-control";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/count-badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useModifierKeySymbol } from "@/hooks/use-modifier-key-symbol";
import { setDebugFlag, useDebugFlag } from "@/lib/debug/debug-flag";
import { useHomeFeed } from "@/lib/items/use-home-feed";
import { emptySearchState, useFilterOptions, useSearch } from "@/lib/search";
import { useThemePreference } from "@/lib/use-theme-preference";
import { cn } from "@/lib/utils";
import { useCommandPaletteStore } from "@/stores/command-palette-store";
import {
  currentUserValue,
  type UserProfile,
  useUserStore,
} from "@/stores/user-store";
import {
  HeaderActions,
  HeaderBar,
  HeaderLogo,
  HeaderSearchSlot,
} from "./frame";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  getBadge?: (props: { availableInvites: number }) => number | null;
};

const NAV_ITEMS: NavItem[] = [
  {
    href: "/settings/invites",
    label: "Invites",
    icon: Handshake,
    getBadge: ({ availableInvites }) =>
      availableInvites > 0 ? availableInvites : null,
  },
];

/**
 * Search section component - separated to avoid calling useSearchParams
 * on pages that don't need search functionality.
 */
function HeaderSearchSection() {
  const { state: searchState, setState: setSearchState } = useSearch();
  const { filterOptions, getFilterValuesForType } = useFilterOptions();
  const { settings: homeFeed } = useHomeFeed();
  const hasSearch =
    searchState.query.length > 0 || searchState.filters.length > 0;

  return (
    <HeaderSearchSlot>
      <div className="flex-1">
        <SearchInput
          value={searchState}
          onChange={setSearchState}
          getFilterValues={getFilterValuesForType}
          filterOptions={filterOptions}
          placeholder="Find..."
          focusShortcut
          trailing={
            !hasSearch &&
            homeFeed && (
              <HomeHiddenControl
                settings={homeFeed}
                onSearch={setSearchState}
              />
            )
          }
        />
      </div>
      {searchState.filters.length > 0 && (
        // Pinned to the first line, at that line's height (36px with the mobile
        // filter button, 38px from md), so wrapping chips don't push it down
        <div className="flex min-h-9 flex-wrap items-center justify-end gap-1 self-start md:min-h-[38px] lg:gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSearchState(emptySearchState())}
            className="gap-1.5"
          >
            <X className="size-4" />
            Clear
            <Kbd className="hidden md:inline-flex">esc</Kbd>
          </Button>
          <SaveAsRoomButton searchState={searchState} />
        </div>
      )}
    </HeaderSearchSlot>
  );
}

function MobileOverflowMenu({
  navItems,
  availableInvites,
  className,
}: {
  navItems: NavItem[];
  availableInvites: number;
  className?: string;
}) {
  const totalBadgeCount = navItems.reduce((sum, item) => {
    const badge = item.getBadge?.({ availableInvites });
    return sum + (badge ?? 0);
  }, 0);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost-subtle"
          size="icon"
          className={cn("relative", className)}
          aria-label="More options"
        >
          <MoreVertical size={18} aria-hidden />
          {totalBadgeCount > 0 && <CountBadge count={totalBadgeCount} />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {/* Checklist - renders as menu item */}
        <ChecklistPopover variant="menu-item" />

        <DropdownMenuSeparator />

        {navItems.map((item) => {
          const badge = item.getBadge?.({ availableInvites });
          return (
            <DropdownMenuItem key={item.href} asChild>
              <Link
                href={item.href}
                className="relative flex items-center gap-2"
              >
                <item.icon className="size-4" />
                {item.label}
                {badge && (
                  <CountBadge
                    count={badge}
                    className="relative top-0 right-0 ml-auto"
                  />
                )}
              </Link>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type BaseProps = {
  showSearch?: boolean;
  showHomeLink?: boolean;
  /** Optional custom content for the center slot (replaces search input) */
  centerSlot?: ReactNode;
};

type AuthenticatedProps = BaseProps & {
  isAuthenticated: true;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  /** Signed-in user's id, so the client store can tell users apart */
  userId: string;
  isAdmin?: boolean;
  availableInvites: number;
  signOutAction: () => Promise<void>;
};

type UnauthenticatedProps = BaseProps & {
  isAuthenticated: false;
};

export type DashboardHeaderClientProps =
  | AuthenticatedProps
  | UnauthenticatedProps;

export function DashboardHeaderClient(props: DashboardHeaderClientProps) {
  const {
    showSearch = false,
    showHomeLink = false,
    isAuthenticated,
    centerSlot,
  } = props;

  const modifierKeySymbol = useModifierKeySymbol();
  const userStore = useUserStore();
  const { hydrateUser } = userStore;

  const { setOpen, setUploadDialogOpen } = useCommandPaletteStore();
  const {
    mounted: themeMounted,
    preference: themePreference,
    toggle: toggleTheme,
  } = useThemePreference();
  const router = useRouter();

  // Keyboard shortcut: Cmd+, to open settings
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        router.push("/settings/account");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [router]);

  // Extract authenticated props for hydration (with type narrowing)
  const authProps = isAuthenticated ? props : null;
  const debugFlag = useDebugFlag();

  // Hydrate store with server-fetched values on mount
  useEffect(() => {
    if (authProps) {
      hydrateUser({
        userId: authProps.userId,
        firstName: authProps.firstName,
        lastName: authProps.lastName,
        username: authProps.username,
        email: authProps.email,
        avatarUrl: authProps.avatarUrl,
        availableInvites: authProps.availableInvites,
        isAdmin: authProps.isAdmin,
      });
    }
  }, [authProps, hydrateUser]);

  // Use store value if hydrated, otherwise fall back to prop.
  // Props are used during SSR and initial client render (before useEffect hydrates the store).
  // After hydration, store values take over so mutations (e.g., name changes) reflect immediately.
  // Only the signed-in user's values count — see currentUserValue.
  const fromStore = <K extends keyof UserProfile>(
    key: K,
    fallback: NonNullable<UserProfile[K]> | null,
  ) => {
    const value = currentUserValue({
      state: userStore,
      userId: authProps?.userId,
      key,
    });
    return value !== undefined ? value : fallback;
  };
  const firstName = fromStore("firstName", authProps?.firstName ?? null);
  const lastName = fromStore("lastName", authProps?.lastName ?? null);
  const username = fromStore("username", authProps?.username ?? null);
  const email = fromStore("email", authProps?.email ?? null);
  const avatarUrl = fromStore("avatarUrl", authProps?.avatarUrl ?? null);
  const availableInvites =
    fromStore("availableInvites", authProps?.availableInvites ?? 0) ?? 0;

  // Compute display values for the user dropdown
  // If user has a name (first and/or last), show name on line 1 and @username on line 2
  // Otherwise, show @username on line 1 and email on line 2
  const hasName = firstName || lastName;
  const fullName = [firstName, lastName].filter(Boolean).join(" ") || null;
  const displayLine1 = hasName ? fullName : username ? `@${username}` : null;
  const displayLine2 = hasName
    ? username
      ? `@${username}`
      : null
    : email || null;

  // Determine logo link destination
  const logoHref = isAuthenticated ? "/dashboard" : "/";

  return (
    <HeaderBar>
      <HeaderLogo href={logoHref}>
        {showHomeLink && (
          <Link
            href={isAuthenticated ? "/dashboard" : "/"}
            className="group/home absolute top-full left-2 mt-1 hidden items-center whitespace-nowrap pl-5 text-foreground text-sm opacity-30 transition-opacity hover:opacity-100 xl:flex"
          >
            <ArrowUpLeft className="absolute left-0 size-3.5 transition-transform group-hover/home:-translate-x-0.5 group-hover/home:-translate-y-0.5 group-hover/home:scale-150" />
            take me
            <span className="ml-1 transition-all group-hover/home:font-serif">
              home
            </span>
          </Link>
        )}
      </HeaderLogo>

      <HeaderActions>
        {isAuthenticated ? (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost-subtle"
                  size="icon"
                  onClick={() => setUploadDialogOpen(true)}
                  aria-label="Add item"
                >
                  <Plus size={18} aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                add item
              </TooltipContent>
            </Tooltip>

            {/* Rooms - always visible */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild variant="ghost-subtle" size="icon">
                  <Link href="/rooms" aria-label="Rooms">
                    <DoorOpen size={18} aria-hidden />
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                <span className="font-mono">rooms</span>
              </TooltipContent>
            </Tooltip>

            {/* Desktop-only nav items (Invites) */}
            {NAV_ITEMS.map((item) => {
              const badge = item.getBadge?.({ availableInvites });
              return (
                <Tooltip key={item.href}>
                  <TooltipTrigger asChild>
                    <Button
                      asChild
                      variant="ghost-subtle"
                      size="icon"
                      className="xs:inline-flex hidden"
                    >
                      <Link
                        href={item.href}
                        aria-label={item.label}
                        className="relative"
                      >
                        <item.icon size={18} aria-hidden />
                        {badge && (
                          <CountBadge
                            count={badge}
                            aria-label={`${badge} ${item.label.toLowerCase()} remaining`}
                          />
                        )}
                      </Link>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    <span className="font-mono">
                      {item.label.toLowerCase()}
                    </span>
                  </TooltipContent>
                </Tooltip>
              );
            })}

            {/* Checklist - desktop only */}
            <div className="xs:block hidden">
              <ChecklistPopover />
            </div>

            {/* Mobile overflow menu */}
            <MobileOverflowMenu
              navItems={NAV_ITEMS}
              availableInvites={availableInvites}
              className="xs:hidden"
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="rounded-full"
                  aria-label="Open account menu"
                >
                  <UserAvatar
                    avatarUrl={avatarUrl}
                    firstName={firstName}
                    lastName={lastName}
                    username={username}
                    email={email}
                    className="size-8"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem asChild className="p-0">
                  <Link
                    href={`/@${username}`}
                    className="flex items-center gap-2 px-2 py-2"
                  >
                    <UserAvatar
                      avatarUrl={avatarUrl}
                      firstName={firstName}
                      lastName={lastName}
                      username={username}
                      email={email}
                      className="size-8"
                    />
                    <span className="flex flex-col items-start leading-tight">
                      {displayLine1 && (
                        <span className="font-medium text-sm">
                          {displayLine1}
                        </span>
                      )}
                      {displayLine2 && (
                        <span className="text-muted-foreground text-xs">
                          {displayLine2}
                        </span>
                      )}
                    </span>
                  </Link>
                </DropdownMenuItem>
                {authProps?.isAdmin && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                      <Link href="/admin" className="flex items-center gap-2">
                        <Shield className="size-4" />
                        Admin
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setDebugFlag(!debugFlag)}
                      className="flex items-center gap-2"
                    >
                      <Bug className="size-4" />
                      <span>Debug trace: {debugFlag ? "On" : "Off"}</span>
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link
                    href="/settings/account"
                    className="flex items-center gap-2"
                  >
                    <Settings className="size-4" />
                    <span className="flex-1">Settings</span>
                    <KbdGroup>
                      <Kbd>{modifierKeySymbol}</Kbd>
                      <Kbd>,</Kbd>
                    </KbdGroup>
                  </Link>
                </DropdownMenuItem>
                {themeMounted && (
                  <DropdownMenuItem
                    onClick={toggleTheme}
                    className="flex items-center gap-2"
                  >
                    {themePreference === "light" ? (
                      <Sun className="size-4" />
                    ) : themePreference === "dark" ? (
                      <Moon className="size-4" />
                    ) : (
                      <SunMoon className="size-4" />
                    )}
                    <span>
                      Theme:{" "}
                      {themePreference === "auto"
                        ? "System"
                        : themePreference === "light"
                          ? "Light"
                          : "Dark"}
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setOpen(true)}
                  className="flex items-center gap-2"
                >
                  <Command className="size-4" />
                  <span className="flex-1">Commands</span>
                  <KbdGroup>
                    <Kbd>{modifierKeySymbol}</Kbd>
                    <Kbd>K</Kbd>
                  </KbdGroup>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/help" className="flex items-center gap-2">
                    <CircleHelp className="size-4" />
                    Help
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <SignOutForm action={props.signOutAction}>
                    <button
                      type="submit"
                      className="flex w-full items-center gap-2"
                    >
                      <LogOut className="size-4" />
                      Sign out
                    </button>
                  </SignOutForm>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <>
            <ThemeToggle />
            <Button asChild variant="ghost" size="sm">
              <Link href="/login">Log in</Link>
            </Button>
          </>
        )}
      </HeaderActions>

      {/* Center slot: custom content, search input, or nothing */}
      {centerSlot ? (
        <div className="order-3 w-full basis-full md:order-2 md:w-auto md:min-w-48 md:flex-1 md:basis-auto">
          {centerSlot}
        </div>
      ) : (
        showSearch && isAuthenticated && <HeaderSearchSection />
      )}
    </HeaderBar>
  );
}
