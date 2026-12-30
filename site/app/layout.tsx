import "@fontsource-variable/manrope";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/geist-mono";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Footer, Header } from "@/components/frame";

export const metadata: Metadata = {
  title: { default: "AgentGuard: give AI autonomy, keep control", template: "%s | AgentGuard" },
  description: "A checkpoint between AI agents and their tools. Every action is allowed, refused or held for a person before anything runs. Try the policy in your browser.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#090a11", colorScheme: "dark" };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Header /><main id="main">{children}</main><Footer /></body></html>;
}
