import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trade Sprite — Paper Trading Agent (Live Demo)",
  description: "A paper-trading stock agent on a Fly Sprite. Demo / simulated prices only — no real money.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
