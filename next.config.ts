import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  allowedDevOrigins: [
    '*.run.app',
    'ais-dev-*.run.app',
    'ais-pre-*.run.app',
    'localhost',
    '127.0.0.1',
  ],
  devIndicators: false,
  onDemandEntries: {
    // Keep compiled routes in memory for 24h so idle periods never trigger mid-load rebuilds
    maxInactiveAge: 1000 * 60 * 60 * 24,
    pagesBufferLength: 100,
  },
  experimental: {
    optimizePackageImports: ['lucide-react'],
    devtoolSegmentExplorer: false,
    webpackMemoryOptimizations: process.env.NODE_ENV === 'production',
  },
  outputFileTracingExcludes: {
    '*': [
      'node_modules/@electric-sql/**',
      'node_modules/firebase-tools/**',
      'node_modules/typescript/**',
      'node_modules/eslint/**',
      'node_modules/@next/swc-*/**',
      'node_modules/playwright*/**',
    ],
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Allow access to verified media providers and user avatars.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.pexels.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'cdn.leonardo.ai',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.r2.cloudflarestorage.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), geolocation=(), interest-cohort=()',
          },
        ],
      },
      {
        // Keep deployed HTML and API responses fresh.
        source: '/((?!_next/static|_next/image|favicon.ico).*)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, max-age=0',
          },
        ],
      },
      {
        // Hashed build assets can stay cached across deploys.
        source: '/_next/static/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
  webpack: (config, {dev}) => {
    if (dev) {
      // Avoid 11MB+ eval-source-map bundles that stall preview iframe loading over proxy
      config.devtool = false;
      // Use in-memory webpack caching in dev: avoids disk PackFileCacheStrategy ENOENT errors
      // while keeping compiled server chunks & manifests stable across on-demand route compiles.
      config.cache = { type: 'memory' };
    }
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    return config;
  },
};

export default nextConfig;
