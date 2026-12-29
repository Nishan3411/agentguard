import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "AgentGuard",
  description: "Check, hold and record what AI agents do with their tools",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#16211b" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
