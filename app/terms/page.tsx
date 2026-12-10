import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, FileText } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Terms of Service — StoryFrame AI',
  description:
    'Terms governing StoryFrame AI subscriptions, Studio Credits, automatic failure refunds, and AI video publishing.',
};

export default function TermsOfServicePage() {
  return (
    <div className="min-h-screen bg-[#07090F] text-slate-200 px-6 py-12">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="flex items-center justify-between border-b border-slate-800 pb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.2em] text-amber-400 font-semibold">
                StoryFrame AI · Legal
              </p>
              <h1 className="text-2xl font-bold text-white">Terms of Service</h1>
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
          <h2 className="text-lg font-semibold text-white">1. Studio Accounts &amp; Access</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            StoryFrame AI provides an autonomous multi-agent video production workspace for creating,
            editing, rendering, and publishing short-form and long-form video content. You are responsible
            for maintaining the confidentiality of your Google account credentials and all productions
            created under your workspace.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">
            2. Subscriptions, Studio Credits &amp; Automatic Refunds
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            Paid plans are billed monthly via Stripe across three quality tracks (720p Fast Preview,
            1080p Full HD, and 4K Cinema). Plan entitlements and monthly Studio Credits activate
            automatically once Stripe confirms payment. If an AI synthesis or MP4 master render fails due
            to an upstream or server error after credits are deducted, StoryFrame AI automatically refunds
            the deducted credits back to your account balance and records the refund in your credit ledger.
            You may manage or cancel your subscription at any time through the Stripe Billing Portal.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">3. Content Ownership &amp; AI Disclosure</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            As between you and StoryFrame AI, you retain ownership of the scripts, creative briefs, brand
            kits, and rendered video exports you create using the platform, subject to applicable third-party
            stock media and AI model licenses. When publishing AI-generated or synthetically altered videos
            to platforms such as YouTube, TikTok, or Instagram, you are responsible for complying with each
            platform&apos;s synthetic media disclosure policies.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">4. Acceptable Use &amp; Fair Rate Limits</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            You agree not to use StoryFrame AI to generate unlawful, infringing, deceptive, or harmful
            content, or to attempt to bypass per-user rate limits, concurrency controls, or billing checks.
            We reserve the right to throttle abusive traffic or suspend accounts that violate these terms.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-white">5. Service Availability</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            StoryFrame AI is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis.
            While we maintain automated health monitoring and multi-provider fallbacks, uninterrupted
            availability of third-party AI or publishing APIs cannot be guaranteed.
          </p>
        </section>

        <div className="pt-6 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>StoryFrame AI Studio</span>
          <div className="flex items-center gap-4">
            <Link href="/privacy" className="hover:text-amber-400 transition-colors">
              Privacy Policy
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
