import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';

// Fonts are stored in app/fonts so the app never fetches Google Fonts over the network.
const plusJakarta = localFont({
  src: './fonts/PlusJakartaSans-latin-wght-normal.woff2',
  weight: '200 800',
  style: 'normal',
  display: 'swap',
  variable: '--font-plus-jakarta',
});

const dmSans = localFont({
  src: './fonts/DMSans-latin-wght-normal.woff2',
  weight: '100 1000',
  style: 'normal',
  display: 'swap',
  variable: '--font-dm-sans',
});

const jetbrainsMono = localFont({
  src: './fonts/JetBrainsMono-latin-wght-normal.woff2',
  weight: '100 800',
  style: 'normal',
  display: 'swap',
  variable: '--font-jetbrains-mono',
});

const APP_ORIGIN =
  process.env.APP_URL?.trim().replace(/\/+$/, '') ||
  'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app';

export const metadata: Metadata = {
  metadataBase: new URL(APP_ORIGIN),
  title: 'StoryFrame AI — Autonomous Multi-Agent Video Studio',
  description:
    'Produce 60s–15m videos from prompts, scripts, and visuals with 12 AI agents, neural voiceover, H.264 MP4 rendering, and multi-platform publishing.',
  alternates: {
    canonical: '/',
  },
  openGraph: {
    title: 'StoryFrame AI — Autonomous Multi-Agent Video Studio',
    description:
      'Produce 60s–15m videos from prompts, scripts, and visuals with 12 AI agents, neural voiceover, H.264 MP4 rendering, and multi-platform publishing.',
    url: APP_ORIGIN,
    siteName: 'StoryFrame AI',
    type: 'website',
    images: [
      {
        url: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
        width: 1280,
        height: 720,
        alt: 'StoryFrame AI Autonomous Multi-Agent Video Studio',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'StoryFrame AI — Autonomous Multi-Agent Video Studio',
    description:
      'Produce 60s–15m videos from prompts, scripts, and visuals with 12 AI agents, neural voiceover, H.264 MP4 rendering, and multi-platform publishing.',
    images: ['/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'],
  },
};

const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@type': 'WebApplication',
  name: 'StoryFrame AI',
  applicationCategory: 'MultimediaApplication',
  operatingSystem: 'All',
  url: APP_ORIGIN,
  description:
    'Autonomous multi-agent image and video generation studio for short-form (60s–3m) and long-form (5m–15m) video production, H.264 MP4 master rendering, and multi-platform publishing.',
  offers: {
    '@type': 'AggregateOffer',
    lowPrice: '9',
    highPrice: '449',
    priceCurrency: 'USD',
    offerCount: '12',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${plusJakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
    >
      <body
        suppressHydrationWarning
        className="bg-slate-950 text-slate-100 antialiased selection:bg-amber-500/30 selection:text-amber-200 font-sans"
      >
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED_DATA) }}
        />
        {children}
      </body>
    </html>
  );
}
