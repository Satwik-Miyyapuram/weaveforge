import type { Metadata, Viewport } from "next";
import { FONT_VARIABLES } from "./fonts";
import "./globals.css";
import { AuthProvider } from "@/features/auth/ui/auth-provider";
import { SdkInboxDrain } from "@/features/experiments/ui/sdk-inbox-drain";
import { AppShell } from "./app-shell";
import { THEME_BOOT_SCRIPT } from "@/lib/theme/theme";
import { ThemeColorMeta } from "./theme-color-meta";
import { WindowScrollbar } from "@/components/window-scrollbar";
import { MemoryMeter } from "@/components/memory-meter";
import { DesktopTitleBar } from "@/components/desktop-title-bar";
import { DESKTOP_BOOT_SCRIPT, TITLE_BAR_BOOT_SCRIPT } from "@/components/desktop-title-bar-boot";
import { DesktopWindowIcon } from "@/features/desktop-window-icon";
import { PlanWidgetTheme } from "@/components/plan-widget-theme";
import { CrtGlass } from "@/lib/theme/crt-glass-canvas";
import { GlassBackdrop } from "@/components/glass-backdrop";
import { ReactiveMotion } from "./reactive-motion";
import { ServiceWorkerRegister } from "@/components/service-worker-register";
import { ClientRuntimeRecovery } from "@/components/client-runtime-recovery";

export const metadata: Metadata = {
  title: "WeaveForge",
  description: "A private research environment for literature, experiments, and logs.",
  manifest: "/manifest.webmanifest",
  // The SVG themes itself from the OS colour scheme. Browsers without SVG favicons
  // get a PNG for their scheme: the light emblem, or the light-ink variant on dark.
  // iOS ignores an SVG touch icon and screenshots the page instead, so the home
  // screen gets a 180px PNG (full-bleed; iOS rounds the corners itself).
  icons: {
    icon: [
      { url: "/icons/weave_forge.svg", type: "image/svg+xml" },
      { url: "/icons/icon-512.png", type: "image/png", media: "(prefers-color-scheme: light)" },
      { url: "/icons/icon-512-dark.png", type: "image/png", media: "(prefers-color-scheme: dark)" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, title: "WeaveForge", statusBarStyle: "black-translucent" },
  // Next 14 writes only the unprefixed `mobile-web-app-capable`; older iPadOS
  // still needs Apple's name to open the home-screen app without Safari's bars.
  other: { "apple-mobile-web-app-capable": "yes" },
};

export const viewport: Viewport = {
  // Static fallback before JS/ThemeColorMeta — Amoled black (default theme).
  // ThemeColorMeta + boot script then track the live --bg.
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * The authed shell is entirely client-rendered (auth/session resolve in the
 * browser), so routes can be statically prerendered. Static routes let Next
 * prefetch them on <Link> hover/viewport, making tab navigation instant instead
 * of paying a per-click server RSC round-trip.
 */

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={FONT_VARIABLES}
    >
      <head>
        <meta name="mobile-web-app-capable" content="yes" />
        <script
          dangerouslySetInnerHTML={{
            __html: THEME_BOOT_SCRIPT,
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: TITLE_BAR_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: DESKTOP_BOOT_SCRIPT }} />
      </head>
      <body>
        {/* First focusable thing on the page, ahead of the desktop title bar
            and the nine-item nav, so a keyboard user reaches content in one
            Tab. Hidden until focused; `base.css` already draws the ring. */}
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <ThemeColorMeta />
        <ReactiveMotion />
        <ServiceWorkerRegister />
        <ClientRuntimeRecovery />
        <WindowScrollbar />
        <MemoryMeter />
        <DesktopTitleBar />
        <DesktopWindowIcon />
        <PlanWidgetTheme />
        <CrtGlass />
        {/* Hidden SVG filter + pre-dithered drifting blobs for Liquid Glass surface mode.
            colorInterpolationFilters="sRGB" prevents Chromium's 8-bit linearRGB round-trip
            from collapsing dark/AMOLED shades into posterized camo bands. */}
        <svg className="glass-svg" aria-hidden="true">
          <filter id="glass-distortion" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.008" numOctaves="2" seed="2" result="rawNoise" />
            <feGaussianBlur in="rawNoise" stdDeviation="2" result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="44" xChannelSelector="R" yChannelSelector="G" />
          </filter>
          <filter id="glass-card-distortion" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.010" numOctaves="2" seed="5" result="rawNoise" />
            <feGaussianBlur in="rawNoise" stdDeviation="2" result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="16" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
        <GlassBackdrop />
        <AuthProvider>
          <SdkInboxDrain />
          <AppShell>{children}</AppShell>
        </AuthProvider>
      </body>
    </html>
  );
}
