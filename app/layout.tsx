import type { Metadata } from "next";
import { Roboto_Mono } from "next/font/google";
import "./globals.css";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { NextIntlClientProvider } from "next-intl";
import { Suspense } from "react";
import DoodleBackground from "@/components/DoodleBackground";
import Footer from "@/components/Footer";
import HeaderWrapper from "@/components/HeaderWrapper";
import { JsonLd } from "@/components/JsonLd";
import { Toaster } from "@/components/ui/sonner";
import { getDoodleImages } from "@/lib/getDoodles";
import { buildSiteJsonLd, getSiteBaseUrl } from "@/lib/utils";
import Providers from "@/providers/ProgressBarProvider";

const robotoMono = Roboto_Mono({
  subsets: ["latin"],
  variable: "--font-roboto-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(getSiteBaseUrl()),
  title: "HackKU27",
  description:
    "The Official Website for HackKU 2027. Join us for a weekend of innovation, coding, and creativity at the University of Kansas!",
  icons: {
    // icon: "/images/branding/logo_white_bg.png",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const doodleImages = await getDoodleImages();

  return (
    <html lang="en" suppressHydrationWarning className={robotoMono.className}>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <JsonLd data={buildSiteJsonLd()} />
      </head>
      <body className="antialiased min-h-screen flex flex-col">
        <Suspense>
          <NextIntlClientProvider messages={null}>
            <Providers>
              <div className="flex flex-col min-h-screen">
                <DoodleBackground images={doodleImages} />
                <HeaderWrapper />
                <main
                  className="flex-grow relative z-10"
                  style={{ paddingTop: "clamp(160px, 10vw, 230px)" }}>
                  {children}
                </main>
                <Footer />
                <Toaster />
                <Analytics />
                <SpeedInsights />
              </div>
            </Providers>
          </NextIntlClientProvider>
        </Suspense>
      </body>
    </html>
  );
}
