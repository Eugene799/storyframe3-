import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, ShieldCheck } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Privacy Policy — StoryFrame AI',
  description:
    'Learn how StoryFrame AI protects your account, media assets, encrypted OAuth tokens, and billing information.',
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-[#07090F] text-slate-200 px-6 py-12">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="flex items-center justify-between border-b border-slate-800 pb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.2em] text-amber-400 font-semibold">
                StoryFrame AI · Compliance
              </p>
              <h1 className="text-2xl font-bold text-white">Privacy Policy</h1>
            </div>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold border border-slate-700 hover:bg-slate-800 text-slate-200 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Studio
          </Link>
        </div>

        <p className="text-xs font-mono text-slate-400">
          Effective Date: December 9, 2026
        </p>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">1. Information We Collect</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            When you sign in to StoryFrame AI with Google Authentication, we store your account identifier,
            email address, display name, and avatar URL to provision your private studio workspace. We also
            store the scripts, storyboards, scenes, rendered videos, brand kits, and credit ledger entries
            you create inside your account.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">
            2. Google &amp; YouTube API Services Disclosure
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            If you connect your YouTube channel to publish videos directly from StoryFrame AI, we request
            only the permissions required to upload videos and read basic channel details. StoryFrame AI&apos;s
            use and transfer to any other app of information received from Google APIs adheres to the{' '}
            <strong className="text-white">Google API Services User Data Policy</strong>, including the
            Limited Use requirements. OAuth access tokens are encrypted at rest using authenticated
            AES-256-GCM encryption and are never shared with third-party advertisers.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">3. Payments &amp; Billing Data</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Subscription payments are processed securely by Stripe. StoryFrame AI never receives or stores
            your full credit card number or CVV. We retain only your active plan tier, Studio Credit balance,
            and auditable transaction history (including automatic credit refunds on failed renders).
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">4. Media Storage &amp; AI Processing</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Prompts, scripts, and generated media assets are transmitted over encrypted TLS connections to
            the AI providers and cloud storage buckets configured for video production. Compiled MP4 masters
            are served via short-lived signed URLs, and temporary processing files are automatically purged.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">5. Your Rights &amp; Data Portability</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            You may export a complete JSON copy of your studio projects, scenes, assets, and credit ledger
            at any time from the Settings panel inside StoryFrame AI. You may also delete individual projects
            or revoke connected OAuth accounts at any time through your Google Account security settings.
          </p>
        </section>

        <div className="pt-6 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>StoryFrame AI Studio</span>
          <div className="flex items-center gap-4">
            <Link href="/terms" className="hover:text-amber-400 transition-colors">
              Terms of Service
            </Link>
            <Link href="/" className="hover:text-amber-400 transition-colors">
              Studio Workspace
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
