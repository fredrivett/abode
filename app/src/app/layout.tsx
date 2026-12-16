import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Hedvig_Letters_Serif } from "next/font/google";
import { Suspense } from "react";
import { Toaster } from "sonner";
import "./globals.css";
import { CommandPalette } from "@/components/command-palette";
import { DebugTools } from "@/components/debug/debug-tools";
import { Footer } from "@/components/footer";
import { SessionStateReset } from "@/components/session/session-state-reset";
import { PostHogIdentity } from "@/components/tracking/posthog-identity";
import { APP_NAME } from "@/lib/app";
import { branchTitlePrefix } from "@/lib/branch-title";
import { GRID_DENSITY_INIT_SCRIPT } from "@/lib/grid-density";
import { STARTUP_IMAGES } from "@/lib/pwa/startup-images";
import { QueryProvider } from "@/lib/query-client";
import { X_HANDLE } from "@/lib/social";
import { THEME_INIT_SCRIPT } from "@/lib/theme-script";
import { getAppBaseUrl } from "@/lib/url";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const hedvigSerif = Hedvig_Letters_Serif({
  variable: "--font-hedvig-serif",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#1f1f1f" },
  ],
  width: "device-width",
  initialScale: 1,
};

// Prefix the tab title with the git branch during local dev so parallel branch
// checkouts are easy to tell apart. GIT_BRANCH is only injected in development,
// so production is unaffected. Using a template also prefixes pages that set
// their own title (e.g. "Help | abode").
const branchPrefix = branchTitlePrefix();

export const metadata: Metadata = {
  // Resolves relative OG image / canonical URLs to absolute ones for crawlers
  metadataBase: new URL(getAppBaseUrl()),
  title: {
    default: `${branchPrefix}${APP_NAME}`,
    template: `${branchPrefix}%s`,
  },
  description: "the home for your info",
  applicationName: APP_NAME,
  twitter: { card: "summary_large_image", site: `@${X_HANDLE}` },
  icons: {
    icon: [
      {
        url: "/favicon-light.png",
        type: "image/png",
        media: "(prefers-color-scheme: light)",
      },
      {
        url: "/favicon-dark.png",
        type: "image/png",
        media: "(prefers-color-scheme: dark)",
      },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: APP_NAME,
    startupImage: STARTUP_IMAGES.map(({ name, media }) => ({
      // Bump v when the images change: browsers and CDNs cache them by URL
      url: `/icons/startup/${name}?v=1`,
      media,
    })),
  },
  // appleWebApp.capable emits only the unprefixed mobile-web-app-capable, and
  // iOS shows the startup images above only with the apple- prefixed tag
  other: { "apple-mobile-web-app-capable": "yes" },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The font variables live on <html>, where Tailwind sets the page's
    // font-family; on <body> the sans stack falls back to the system font
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${hedvigSerif.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Applies the persisted theme before first paint so every route
            (including auth pages that render no header/toggle) avoids a flash
            of the wrong mode. Lives in <head> so it runs before the body
            renders, and so it's not a `body > script` — PostHog's loader
            (instrumentation-client) inserts its own script before the first
            `body > script`, which would otherwise shift this node's DOM
            position and break hydration. The grid zoom script does the same
            for the localStorage-only zoom level, which sizes the dashboard's
            server-rendered loading skeleton. */}
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static, constant-built bootstrap scripts
          dangerouslySetInnerHTML={{
            __html: THEME_INIT_SCRIPT + GRID_DENSITY_INIT_SCRIPT,
          }}
        />
      </head>
      <body className="flex min-h-screen flex-col antialiased">
        <QueryProvider>
          <div className="flex flex-1 flex-col">{children}</div>
          <Suspense>
            <CommandPalette />
          </Suspense>
          <Footer />
          <SessionStateReset />
          <PostHogIdentity />
          <DebugTools />
        </QueryProvider>
        <Toaster
          richColors
          theme="system"
          // Sonner's own styles beat utilities, hence the `!`s. The app font
          // (Sonner defaults to the system one); the icon sits on the title's
          // first baseline, shifted to centre on its capitals, while a
          // one-line title stays centred on the 24px button; and the button
          // takes a tint of the toast's colour
          toastOptions={{
            classNames: {
              toast: "font-sans! items-baseline!",
              icon: "translate-y-[5.5px]",
              content: "min-h-6 justify-center",
              actionButton:
                "self-center bg-current/10! text-current! hover:bg-current/15! transition-colors",
            },
          }}
        />
      </body>
    </html>
  );
}
