import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Archivo, self-hosted with its full width axis: wide titles, narrow numbers.
const archivo = localFont({
  src: "../fonts/archivo.woff2",
  variable: "--font-archivo",
  weight: "100 900",
  display: "swap",
  declarations: [{ prop: "font-stretch", value: "62% 125%" }],
});

export const metadata: Metadata = {
  title: { default: "StatXD OS", template: "%s · StatXD OS" },
  description: "One system for the front desk, the stockroom and the books: scheduling, records, inventory, billing and staff for clinics, restaurants, contractors and gyms.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#f6f8fb" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>{children}</body>
    </html>
  );
}
