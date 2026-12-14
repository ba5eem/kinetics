import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-700.css";
import "./globals.css";
import { Hints } from "@/components/Hints";
import { AccountBar } from "@/components/account/AccountBar";
import { AccountProvider } from "@/components/account/AccountProvider";

export const metadata: Metadata = {
  title: "Kinetics by Cyclebyte",
  description: "Free, open-source sports intelligence for schools and amateur teams.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <AccountProvider>
          <AccountBar />
          {children}
        </AccountProvider>
        <Hints />
      </body>
    </html>
  );
}
