import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trade Sprite — Paper Trading Agent",
  description: "A paper-trading stock agent on a Fly Sprite. Real Yahoo Finance prices — no real money.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
