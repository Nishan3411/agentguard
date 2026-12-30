import "@fontsource-variable/manrope";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/geist-mono";
import "./globals.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "AgentGuard",
  description: "Check, hold and record what AI agents do with their tools",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#090a11" };

/** Before the first paint, so a light-theme reader never sees a dark flash. */
const THEME = `try{document.documentElement.dataset.theme=localStorage.getItem("ag-theme")==="light"?"light":"dark"}catch{}`;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
