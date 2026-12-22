import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Providers } from "@/components/providers";
import { ServiceWorker } from "@/components/service-worker";
import "./globals.css";

// Served from our own origin (no Google request at build or run time).
const inter = localFont({
  src: [
    { path: "../fonts/inter-440.woff2", weight: "100 560", style: "normal" },
    { path: "../fonts/inter-680.woff2", weight: "561 900", style: "normal" },
  ],
  display: "swap",
  variable: "--font-inter",
});
const newsreader = localFont({ src: "../fonts/newsreader.woff2", weight: "500", display: "swap", variable: "--font-newsreader" });

export const metadata: Metadata = {
  title: "HRMS",
  description: "Attendance, leave, payslips and people in one place.",
  applicationName: "HRMS",
  appleWebApp: { capable: true, title: "HRMS", statusBarStyle: "default" },
  icons: {
    icon: "/favicon.png",
    apple: "/icons/apple-touch-icon.png",
  },
  formatDetection: { telephone: false },
  robots: { index: false, follow: false }, // internal tool
};

export const viewport: Viewport = {
  themeColor: "#FFFDF8",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${newsreader.variable}`}>
      <body>
        <Providers>{children}</Providers>
        <ServiceWorker />
      </body>
    </html>
  );
}
