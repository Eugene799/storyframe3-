'use client';

import React, { useState, useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
} from 'firebase/auth';
import { auth, googleAuthProvider } from '@/src/lib/firebase.ts';
import { QUALITY_TRACK_CATALOG, type QualityTrackId } from '@/src/lib/pricing-plans.ts';
import { ArrowRight, Check, Play, Eye, EyeOff } from 'lucide-react';

interface ShowcaseFrame {
  id: string;
  label: string;
  title: string;
  spec: string;
  imageUrl: string;
}

const SHOWCASE_FRAMES: ShowcaseFrame[] = [
  {
    id: 'quantum',
    label: 'Short-Form 60s',
    title: 'Quantum Horizon: Autonomous Cleanrooms',
    spec: '10 scenes · 24kHz voiceover · H.264/AAC MP4 · $0.30 draft',
    imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
  },
  {
    id: 'abyssal',
    label: 'Long-Form 5m',
    title: 'Abyssal Glass: Deep-Sea Observatory',
    spec: '50 scenes · Multi-chapter script · Brand Kit lock · 16:9',
    imageUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
  },
  {
    id: 'alpine',
    label: 'Global Dubbing',
    title: 'Alpine Ridge Telemetry Expedition',
    spec: '8 languages · Synced SRT captions · 6-platform publish',
    imageUrl: '/assets/images/scene_alpine_expedition_1796698005532.jpg',
  },
];

const WORKFLOW_STEPS = [
  {
    num: '01.',
    title: 'Prompt, Script, or URL',
    detail:
      'Start from a creative brief, paste an existing script, or convert any blog post or YouTube link into a structured beat map.',
  },
  {
    num: '02.',
    title: '12-Agent Production Graph',
    detail:
      'Specialized agents lock intent, write retention hooks, design visual continuity, generate imagery, and record 24kHz voiceovers.',
  },
  {
    num: '03.',
    title: 'Magic Box & Timeline Control',
    detail:
      'Issue plain-English edits to adjust pacing, swap licensed 4K B-roll, clone voices, apply brand styling, or auto-dub in 8 languages.',
  },
  {
    num: '04.',
    title: 'Compile MP4 & Publish',
    detail:
      'Render verified H.264/AAC MP4 masters with signed cloud downloads and publish directly to YouTube or schedule across 6 platforms.',
  },
];

function mapFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before finishing. Click Continue with Google to try again.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Allow popups for this site and click Continue with Google again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In to access your studio.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Double-check your credentials or use Continue with Google.';
    case 'auth/operation-not-allowed':
      return 'Email/password sign-in is not enabled for this workspace yet. Please click Continue with Google above for instant access.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Wait a moment and try again.';
    default:
      return error instanceof Error
        ? error.message
        : 'Unable to complete sign-in. Please try Continue with Google.';
  }
}

export default function WelcomeLandingPage() {
  const [authMode, setAuthMode] = useState<'signup' | 'signin'>('signup');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);

  const [activeFrameIdx, setActiveFrameIdx] = useState(0);
  const [selectedTrack, setSelectedTrack] = useState<QualityTrackId>('fast_preview');
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  const activeFrame = SHOWCASE_FRAMES[activeFrameIdx] || SHOWCASE_FRAMES[0];
  const activeTrackSpec = QUALITY_TRACK_CATALOG[selectedTrack];

  const focusAuthCard = (mode: 'signup' | 'signin', note?: string) => {
    setAuthMode(mode);
    setAuthError(null);
    if (note) setAuthInfo(note);
    const el = document.getElementById('studio-auth');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    window.setTimeout(() => {
      emailInputRef.current?.focus();
    }, 350);
  };

  const handleGoogleAuth = async () => {
    setAuthError(null);
    setAuthInfo(null);
    setIsGoogleLoading(true);
    try {
      await signInWithPopup(auth, googleAuthProvider);
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err));
    } finally {
      setIsGoogleLoading(false);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setAuthError('Enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setAuthError('Password must be at least 6 characters.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (authMode === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        if (fullName.trim()) {
          await updateProfile(cred.user, { displayName: fullName.trim() });
        }
      } else {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      }
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordReset = async () => {
    setAuthError(null);
    setAuthInfo(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setAuthError('Enter your account email first, then click Reset password.');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, trimmedEmail);
      setAuthInfo(`Password reset link sent to ${trimmedEmail}.`);
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err));
    }
  };

  return (
    <div className="min-h-screen bg-[#07090F] text-slate-100 flex flex-col">
      {/* Top Bar Contract: Zone 1 Brand Wordmark — Zone 2 4 Nav Links — Zone 3 1 Primary CTA */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#07090F]/95 backdrop-blur-sm">
        <div className="max-w-[1240px] mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            StoryFrame AI
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <a
              href="#capabilities"
              className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#workflow"
              className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Workflow
            </a>
            <a
              href="#pricing"
              className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Pricing
            </a>
            <button
              type="button"
              onClick={() => focusAuthCard('signin')}
              className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          </nav>

          <button
            type="button"
            onClick={() => focusAuthCard('signup')}
            className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Start Creating
          </button>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* HERO SECTION + EMBEDDED AUTH GATE */}
        <section className="max-w-[1240px] mx-auto px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            {/* Left 7 Columns: Proposition + Visual Proof */}
            <div className="lg:col-span-7 flex flex-col justify-between space-y-8">
              <div className="space-y-5">
                <p className="text-xs font-medium text-amber-400 tracking-wide">
                  Autonomous Video Studio · Short-Form 60s–3m · Long-Form 5m–15m
                </p>

                <h1 className="font-display text-[clamp(2.25rem,4vw,3.5rem)] font-bold leading-[1.08] tracking-tight text-white text-balance max-w-2xl">
                  Turn one prompt into a voiced, edited, ready-to-publish video.
                </h1>

                <p className="text-[15px] sm:text-base text-slate-300 leading-relaxed max-w-[62ch]">
                  StoryFrame AI coordinates 12 specialized production agents to write retention-calibrated
                  scripts, generate consistent scenes, add neural voiceovers and 8-language dubbing,
                  compile real H.264 MP4 masters, and publish across your channels from one workspace.
                </p>
              </div>

              {/* Interactive Cinema Showcase Frame */}
              <div className="space-y-3">
                <div className="relative aspect-video w-full rounded-lg overflow-hidden border border-slate-800 bg-slate-900">
                  <Image
                    src={activeFrame.imageUrl}
                    alt={activeFrame.title}
                    fill
                    priority
                    sizes="(max-width: 1024px) 100vw, 58vw"
                    referrerPolicy="no-referrer"
                    className="object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent p-5 flex flex-col justify-end">
                    <div className="flex flex-wrap items-end justify-between gap-4">
                      <div className="space-y-1">
                        <p className="text-xs text-amber-300 font-medium">
                          {activeFrame.label}
                        </p>
                        <h2 className="text-base sm:text-lg font-semibold text-white">
                          {activeFrame.title}
                        </h2>
                        <p className="text-xs text-slate-300 font-mono tabular-nums">
                          {activeFrame.spec}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          focusAuthCard(
                            'signup',
                            'Sign in or create a free studio account to play and edit the 60-second showcase.'
                          )
                        }
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-white/10 hover:bg-white/20 backdrop-blur-sm border border-white/20 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Open in Studio
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {SHOWCASE_FRAMES.map((frame, index) => (
                    <button
                      key={frame.id}
                      type="button"
                      onClick={() => setActiveFrameIdx(index)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        activeFrameIdx === index
                          ? 'bg-slate-800 text-white border border-slate-700'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {frame.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right 5 Columns: Embedded Sign Up / Sign In Card */}
            <div className="lg:col-span-5 flex flex-col">
              <div
                id="studio-auth"
                className="flex-1 rounded-lg border border-slate-800 bg-[#0E1320] p-6 sm:p-8 flex flex-col justify-between space-y-6"
              >
                <div className="space-y-6">
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-slate-950 border border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMode('signup');
                          setAuthError(null);
                        }}
                        className={`py-2 px-3 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          authMode === 'signup'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Create Account
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMode('signin');
                          setAuthError(null);
                        }}
                        className={`py-2 px-3 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          authMode === 'signin'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Sign In
                      </button>
                    </div>

                    <h2 className="font-display text-xl font-bold text-white pt-2">
                      {authMode === 'signup'
                        ? 'Create your StoryFrame studio'
                        : 'Sign in to your dashboard'}
                    </h2>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {authMode === 'signup'
                        ? 'Includes 100 starter Studio Credits, a clean workspace, interactive producer guide, and instant access to automated prompt-to-MP4 creation.'
                        : 'Access your saved projects, storyboard checkpoints, rendered MP4 library, and connected publishing channels.'}
                    </p>
                  </div>

                  {/* Primary Instant Auth: Google */}
                  <button
                    type="button"
                    disabled={isGoogleLoading || isSubmitting}
                    onClick={handleGoogleAuth}
                    className="w-full py-3 px-4 rounded-md bg-white hover:bg-slate-100 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                      />
                    </svg>
                    <span>
                      {isGoogleLoading
                        ? 'Connecting to Google...'
                        : authMode === 'signup'
                        ? 'Continue with Google'
                        : 'Sign In with Google'}
                    </span>
                  </button>

                  <div className="flex items-center gap-3 text-xs text-slate-500">
                    <span className="h-px flex-1 bg-slate-800" />
                    <span>or use email</span>
                    <span className="h-px flex-1 bg-slate-800" />
                  </div>

                  {/* Email & Password Auth Form */}
                  <form onSubmit={handleEmailAuthSubmit} className="space-y-3.5" noValidate>
                    {authMode === 'signup' && (
                      <div>
                        <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                          Full Name
                        </label>
                        <input
                          id="auth-name"
                          type="text"
                          autoComplete="name"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          placeholder="Alex Rivera"
                          className="w-full px-3.5 py-2.5 rounded-md bg-slate-950 border border-slate-800 focus:border-amber-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
                        />
                      </div>
                    )}

                    <div>
                      <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                        Work or Creator Email
                      </label>
                      <input
                        ref={emailInputRef}
                        id="auth-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@studio.com"
                        className="w-full px-3.5 py-2.5 rounded-md bg-slate-950 border border-slate-800 focus:border-amber-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
                          Password
                        </label>
                        {authMode === 'signin' && (
                          <button
                            type="button"
                            onClick={handlePasswordReset}
                            className="text-xs text-amber-400 hover:text-amber-300 cursor-pointer"
                          >
                            Reset password
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <input
                          id="auth-password"
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Minimum 6 characters"
                          className="w-full px-3.5 py-2.5 pr-10 rounded-md bg-slate-950 border border-slate-800 focus:border-amber-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
                        />
                        <button
                          type="button"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          onClick={() => setShowPassword((prev) => !prev)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    {authError && (
                      <div
                        role="alert"
                        className="p-3 rounded-md border border-rose-500/40 bg-rose-950/40 text-xs text-rose-200 leading-relaxed"
                      >
                        {authError}
                      </div>
                    )}

                    {authInfo && (
                      <div
                        role="status"
                        className="p-3 rounded-md border border-emerald-500/40 bg-emerald-950/40 text-xs text-emerald-200 leading-relaxed"
                      >
                        {authInfo}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={isSubmitting || isGoogleLoading}
                      className="w-full py-3 px-4 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <span>
                        {isSubmitting
                          ? 'Entering Studio...'
                          : authMode === 'signup'
                          ? 'Create Account & Enter Dashboard'
                          : 'Sign In to Dashboard'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>
                </div>

                <div className="pt-4 border-t border-slate-800/80 text-[11px] text-slate-400 leading-relaxed">
                  By continuing, you agree to our{' '}
                  <Link href="/terms" className="text-slate-200 underline underline-offset-2 hover:text-amber-400">
                    Terms of Service
                  </Link>{' '}
                  and{' '}
                  <Link href="/privacy" className="text-slate-200 underline underline-offset-2 hover:text-amber-400">
                    Privacy Policy
                  </Link>
                  . Failed renders automatically refund your Studio Credits.
                </div>
              </div>
            </div>
          </div>

          {/* 4-Column Full-Width Studio Proof Strip */}
          <div className="mt-12 pt-8 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">12 Agents</div>
              <p className="text-xs text-slate-400 mt-1">
                Script, storyboard, visual continuity, voiceover, QA, and recovery
              </p>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">60s – 15m</div>
              <p className="text-xs text-slate-400 mt-1">
                Vertical 9:16 shorts, square 1:1 reels, and widescreen 16:9 docs
              </p>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">H.264 / AAC</div>
              <p className="text-xs text-slate-400 mt-1">
                Server-compiled MP4 masters stored with signed cloud downloads
              </p>
            </div>
            <div>
              <div className="font-mono text-2xl font-bold text-white tabular-nums">$0.03 / scene</div>
              <p className="text-xs text-slate-400 mt-1">
                Draft 60s video for $0.30 with automatic refunds on job failure
              </p>
            </div>
          </div>
        </section>

        {/* CAPABILITIES BENTO GRID — EVERYTHING THE APP OFFERS */}
        <section id="capabilities" className="border-t border-slate-800/80 py-20">
          <div className="max-w-[1240px] mx-auto px-6 space-y-12">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-medium text-amber-400">Complete Production Suite</p>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white text-balance">
                Everything needed from first idea to published channel.
              </h2>
              <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
                Replace disconnected prompt tools, stock subscriptions, voice apps, and timeline editors
                with a single database-backed studio built for repeatable publishing.
              </p>
            </div>

            {/* Asymmetric Bento Row 1 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <article className="lg:col-span-7 rounded-lg border border-slate-800 bg-[#0E1320] overflow-hidden flex flex-col justify-between">
                <div className="p-6 sm:p-7 space-y-3">
                  <h3 className="font-display text-xl font-semibold text-white">
                    01. 12-Agent Production Graph &amp; 6-Stage Viral Beat Map
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Every project runs through a checkpointed multi-agent pipeline: Intent Lock,
                    0–3s visual hook calibration, 3–5s narrative bridge, 5-second pattern-interrupt
                    re-hooks, scene-by-scene image and motion prompts, and automated QA recovery.
                  </p>
                  <p className="text-xs text-slate-400 font-mono">
                    Text-to-Video · Script-to-Video · Image-to-Video · Checkpoint Recovery
                  </p>
                </div>
                <div className="relative h-56 sm:h-64 w-full border-t border-slate-800">
                  <Image
                    src="/assets/images/scene_oceanic_observatory_1796698006023.jpg"
                    alt="Multi-chapter documentary storyboard scene inside an underwater glass observatory"
                    fill
                    sizes="(max-width: 1024px) 100vw, 58vw"
                    referrerPolicy="no-referrer"
                    className="object-cover"
                  />
                </div>
              </article>

              <article className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#0E1320] p-6 sm:p-7 flex flex-col justify-between space-y-6">
                <div className="space-y-3">
                  <h3 className="font-display text-xl font-semibold text-white">
                    02. Magic Box Prompt-to-Edit Director
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Edit your entire timeline in plain English without manually clicking through
                    dozens of tracks. Tell the Magic Box to tighten pacing, switch every scene to
                    orbital tracking shots, update captions, or swap in fresh footage.
                  </p>
                </div>
                <div className="space-y-3 pt-4 border-t border-slate-800/80 text-xs">
                  <div className="p-3 rounded bg-slate-950 border border-slate-800 font-mono text-slate-200">
                    &ldquo;Switch all scenes to Orbital Tracking Shot and add Whip Pan transitions.&rdquo;
                  </div>
                  <div className="p-3 rounded bg-slate-950 border border-slate-800 font-mono text-slate-200">
                    &ldquo;Tighten scene pacing by 20% and replace Scene 3 with aerial ocean B-roll.&rdquo;
                  </div>
                  <p className="text-slate-400">
                    Non-destructive timeline updates · Version snapshots saved to PostgreSQL
                  </p>
                </div>
              </article>
            </div>

            {/* Asymmetric Bento Row 2 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <article className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#0E1320] p-6 sm:p-7 flex flex-col justify-between space-y-6">
                <div className="space-y-3">
                  <h3 className="font-display text-xl font-semibold text-white">
                    03. 4K Stock B-Roll Vault &amp; AI Visual Synthesis
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Blend generated cinema stills with real licensed HD/4K stock video clips from
                    Pexels, VideoGen, Everypixel, and Leonardo AI. Preview every cut at 60fps with smooth camera
                    motion and synchronized word-level captions before compiling.
                  </p>
                </div>
                <div className="relative h-44 w-full rounded-md overflow-hidden border border-slate-800">
                  <Image
                    src="/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg"
                    alt="Vertical 9:16 editorial architectural footage for short-form video reels"
                    fill
                    sizes="(max-width: 1024px) 100vw, 40vw"
                    referrerPolicy="no-referrer"
                    className="object-cover"
                  />
                </div>
              </article>

              <article className="lg:col-span-7 rounded-lg border border-slate-800 bg-[#0E1320] overflow-hidden flex flex-col justify-between">
                <div className="p-6 sm:p-7 space-y-3">
                  <h3 className="font-display text-xl font-semibold text-white">
                    04. Neural Voice Studio, Voice Cloning &amp; 8-Language Auto-Dubbing
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Record crisp 24kHz narrations with studio voices or save a custom ElevenLabs voice
                    profile to your workspace. Translate and re-voice an entire multi-scene project into
                    Spanish, French, German, Japanese, Portuguese, Hindi, Arabic, or Mandarin in one click.
                  </p>
                  <p className="text-xs text-slate-400 font-mono">
                    24kHz WAV Audio · Custom Voice Profiles · Synced Word-Level SRT Subtitles
                  </p>
                </div>
                <div className="relative h-56 sm:h-64 w-full border-t border-slate-800">
                  <Image
                    src="/assets/images/scene_alpine_expedition_1796698005532.jpg"
                    alt="High-altitude alpine documentary frame ready for multilingual narration"
                    fill
                    sizes="(max-width: 1024px) 100vw, 58vw"
                    referrerPolicy="no-referrer"
                    className="object-cover"
                  />
                </div>
              </article>
            </div>

            {/* Asymmetric Bento Row 3 */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <article className="lg:col-span-6 rounded-lg border border-slate-800 bg-[#0E1320] p-6 sm:p-7 space-y-3">
                <h3 className="font-display text-xl font-semibold text-white">
                  05. URL Repurposer &amp; Persistent Brand Kit Lock
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Paste a blog article, Wikipedia page, or YouTube URL to extract a production-ready
                  short-form or documentary brief. Lock your brand palette, typography, caption style,
                  and character visual bible in Cloud SQL and Cloudflare R2 so every video looks
                  unmistakably yours.
                </p>
                <p className="text-xs text-slate-400 font-mono pt-2">
                  Blog-to-Video · YouTube Repurposing · Character Consistency Lock
                </p>
              </article>

              <article className="lg:col-span-6 rounded-lg border border-slate-800 bg-[#0E1320] p-6 sm:p-7 space-y-3">
                <h3 className="font-display text-xl font-semibold text-white">
                  06. Verified H.264 MP4 Rendering &amp; 6-Platform Auto-Publisher
                </h3>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Compile genuine H.264/AAC MP4 masters on the server with downloadable signed links.
                  Generate 8 curiosity-gap title variants, 4-word thumbnail hooks, SRT caption files,
                  and publish directly to YouTube via encrypted OAuth or schedule across TikTok,
                  Instagram Reels, X, and Farcaster.
                </p>
                <p className="text-xs text-slate-400 font-mono pt-2">
                  FFmpeg Master Compiler · Cloudflare R2 Storage · Direct YouTube OAuth Upload
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* WORKFLOW SECTION */}
        <section id="workflow" className="border-t border-slate-800/80 py-20 bg-[#0A0E18]">
          <div className="max-w-[1240px] mx-auto px-6 space-y-10">
            <div className="max-w-xl space-y-2">
              <p className="text-xs font-medium text-amber-400">How Production Works</p>
              <h2 className="font-display text-3xl font-bold tracking-tight text-white text-balance">
                Four structured stages from brief to distribution.
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {WORKFLOW_STEPS.map((step) => (
                <div
                  key={step.num}
                  className="rounded-lg border border-slate-800 bg-[#0E1320] p-6 space-y-3"
                >
                  <div className="font-mono text-sm font-semibold text-amber-400 tabular-nums">
                    {step.num}
                  </div>
                  <h3 className="font-display text-base font-semibold text-white">
                    {step.title}
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">{step.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* TRANSPARENT 3-TRACK PRICING PREVIEW */}
        <section id="pricing" className="border-t border-slate-800/80 py-20">
          <div className="max-w-[1240px] mx-auto px-6 space-y-10">
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
              <div className="max-w-2xl space-y-2">
                <p className="text-xs font-medium text-amber-400">
                  Predictable Per-Scene Economics · 3 Quality Tracks
                </p>
                <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white text-balance">
                  Start free with 100 credits. Scale only when you publish.
                </h2>
                <p className="text-sm text-slate-300">
                  Every subscription uses verified Stripe billing, transparent credit accounting,
                  and automatic credit refunds if any AI job or MP4 render fails.
                </p>
              </div>

              {/* Interactive Track Filter */}
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-slate-900 border border-slate-800 self-start max-w-full">
                {(
                  [
                    { id: 'fast_preview', label: '720p Draft · $0.03/scene' },
                    { id: 'standard', label: '1080p HD · $0.07/scene' },
                    { id: 'high_quality', label: '4K Cinema · $0.14/scene' },
                  ] as const
                ).map((track) => (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => setSelectedTrack(track.id)}
                    className={`px-3 py-2 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      selectedTrack === track.id
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {track.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
              {activeTrackSpec.plans.map((plan) => (
                <div
                  key={plan.id}
                  className={`rounded-lg border p-6 flex flex-col justify-between space-y-6 ${
                    plan.highlighted
                      ? 'border-amber-500/60 bg-[#121829]'
                      : 'border-slate-800 bg-[#0E1320]'
                  }`}
                >
                  <div className="space-y-4">
                    <div>
                      <p className="text-xs text-slate-400">{plan.tag}</p>
                      <h3 className="font-display text-lg font-bold text-white mt-0.5">
                        {plan.name}
                      </h3>
                    </div>

                    <div className="flex items-baseline gap-1">
                      <span className="font-mono text-3xl font-bold text-white tabular-nums">
                        {plan.priceDisplay}
                      </span>
                      <span className="text-xs text-slate-400">/ month</span>
                    </div>

                    <p className="text-xs text-slate-300 font-mono tabular-nums">
                      {plan.credits.toLocaleString()} credits · {plan.scenesIncluded} scenes
                    </p>

                    <ul className="space-y-2 pt-2 border-t border-slate-800/80 text-xs text-slate-300">
                      <li className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>Up to {plan.short60sCount} sixty-second videos/mo</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                        <span>Up to {plan.long5mCount} five-minute docs/mo</span>
                      </li>
                      {plan.features.slice(0, 2).map((feat) => (
                        <li key={feat} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      focusAuthCard(
                        'signup',
                        `Create your account to enter the studio and activate ${plan.name} (${plan.priceDisplay}/mo) in Billing.`
                      )
                    }
                    className={`w-full py-2.5 px-4 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      plan.highlighted
                        ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                        : 'bg-slate-800 hover:bg-slate-700 text-white'
                    }`}
                  >
                    Start with {plan.name}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* FINAL CONVERSION BAND */}
        <section className="border-t border-slate-800/80 py-16 bg-[#0A0E18]">
          <div className="max-w-[1240px] mx-auto px-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="space-y-2 max-w-xl">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white text-balance">
                Ready to direct your next video?
              </h2>
              <p className="text-sm text-slate-300">
                Sign up in seconds with Google or email to reach your StoryFrame AI studio dashboard.
              </p>
            </div>
            <button
              type="button"
              onClick={() => focusAuthCard('signup')}
              className="px-6 py-3 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0 self-start md:self-auto cursor-pointer"
            >
              <span>Create Free Studio Account</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 py-8 bg-[#07090F]">
        <div className="max-w-[1240px] mx-auto px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-3">
            <span className="font-display font-semibold text-white">StoryFrame AI</span>
            <span aria-hidden="true">·</span>
            <span>Autonomous Multi-Agent Video Studio</span>
          </div>
          <div className="flex items-center gap-6">
            <Link href="/privacy" className="hover:text-white transition-colors">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-white transition-colors">
              Terms of Service
            </Link>
            <a
              href="/api/health"
              target="_blank"
              rel="noreferrer"
              className="hover:text-white transition-colors"
            >
              System Health
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
