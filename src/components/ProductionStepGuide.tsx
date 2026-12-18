'use client';

import React, { useMemo, useState } from 'react';
import {
  ADVANCED_GUIDE_BLUEPRINTS,
  analyzePromptReadiness,
} from '@/src/lib/autopilot-engine.ts';
import {
  CheckCircle2,
  Circle,
  Sparkles,
  ArrowRight,
  Compass,
  Clapperboard,
  SlidersHorizontal,
  Share2,
  Wand2,
} from 'lucide-react';

interface ProductionStepGuideProps {
  prompt: string;
  onApplyPromptAndConfig: (config: {
    prompt: string;
    title?: string;
  }) => void;
  hasActiveProject: boolean;
  sceneCount: number;
  hasCompiledMp4: boolean;
  hasPublishJob: boolean;
  onLaunchAutopilotView: () => void;
  onOpenDiscover: () => void;
  onOpenProduction: (subTab: 'storyboard' | 'editor' | 'media') => void;
  onOpenPublish: () => void;
}

type GuideStepId = 1 | 2 | 3 | 4 | 5;

export default function ProductionStepGuide({
  prompt,
  onApplyPromptAndConfig,
  hasActiveProject,
  sceneCount,
  hasCompiledMp4,
  hasPublishJob,
  onLaunchAutopilotView,
  onOpenDiscover,
  onOpenProduction,
  onOpenPublish,
}: ProductionStepGuideProps) {
  const [selectedStep, setSelectedStep] = useState<GuideStepId>(1);

  // Interactive 4-part Prompt Architect inputs (for Step 1)
  const [architectSubject, setArchitectSubject] = useState(
    'How solid-state batteries prevent thermal runaway'
  );
  const [architectHook, setArchitectHook] = useState(
    'Start with a dramatic lithium fire failure contrast in the first 3 seconds'
  );
  const [architectVisual, setArchitectVisual] = useState(
    'Isometric cutaway diagrams, clean macro lab shots, warm tungsten contrast'
  );
  const [architectFormat, setArchitectFormat] = useState(
    '60-second vertical 9:16 breakdown for curious tech viewers'
  );

  const readiness = useMemo(() => analyzePromptReadiness(prompt), [prompt]);

  const stepCompletion: Record<GuideStepId, boolean> = {
    1: readiness.hasClearSubject && readiness.hasVisualCues,
    2: hasActiveProject && sceneCount >= 4,
    3: hasActiveProject && sceneCount >= 4,
    4: hasCompiledMp4 || (hasActiveProject && sceneCount >= 4),
    5: hasCompiledMp4 && hasPublishJob,
  };

  const assembledArchitectPrompt = useMemo(() => {
    const parts = [
      architectFormat.trim(),
      `explaining ${architectSubject.trim()}.`,
      architectHook.trim() ? `Hook direction: ${architectHook.trim()}.` : '',
      architectVisual.trim() ? `Visual direction: ${architectVisual.trim()}.` : '',
    ].filter(Boolean);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }, [architectFormat, architectSubject, architectHook, architectVisual]);

  const STEPS: Array<{
    id: GuideStepId;
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 1,
      title: '1. Engineer Your Prompt',
      subtitle: 'Subject, hook conflict & visual cues',
      icon: Wand2,
    },
    {
      id: 2,
      title: '2. Script & Retention Beats',
      subtitle: '0–3s open loop & 6s scene pacing',
      icon: Compass,
    },
    {
      id: 3,
      title: '3. Visual Mix & Voice',
      subtitle: 'Provider rotation & narrator tone',
      icon: Clapperboard,
    },
    {
      id: 4,
      title: '4. Timeline & Audio QA',
      subtitle: 'Trim dead air, motion & captions',
      icon: SlidersHorizontal,
    },
    {
      id: 5,
      title: '5. Master MP4 & Publish',
      subtitle: 'H.264 compile, SRT & A/B titles',
      icon: Share2,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-amber-400">
            Interactive Production Playbook
          </p>
          <h1
            className="text-2xl sm:text-3xl font-bold text-white tracking-tight"
            style={{ textWrap: 'balance' }}
          >
            Step-by-Step Guide to Studio-Grade Automated Videos
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
            Follow these five field-tested stages to move from a raw idea to a compiled H.264/AAC
            MP4 with tight viewer retention—or jump straight to Autopilot at any moment.
          </p>
        </div>

        <button
          type="button"
          onClick={onLaunchAutopilotView}
          className="px-4 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          Go to Autopilot Studio
        </button>
      </div>

      {/* Interactive 5-Stage Navigator + Content Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Navigation Column */}
        <div className="lg:col-span-4 border border-slate-800 bg-slate-900/60 rounded-lg p-3 space-y-1.5">
          {STEPS.map((step) => {
            const Icon = step.icon;
            const active = selectedStep === step.id;
            const done = stepCompletion[step.id];
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setSelectedStep(step.id)}
                className={`w-full text-left px-3.5 py-3 rounded-md transition-colors flex items-start gap-3 cursor-pointer ${
                  active
                    ? 'bg-slate-800 text-white border border-amber-500/40'
                    : 'text-slate-300 hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                <div className="mt-0.5 shrink-0">
                  {done ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Circle
                      className={`w-4 h-4 ${active ? 'text-amber-400' : 'text-slate-500'}`}
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold flex items-center gap-1.5">
                    <Icon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">{step.title}</span>
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">{step.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right Detail Workspace */}
        <div className="lg:col-span-8 border border-slate-800 bg-slate-900/60 rounded-lg p-6 space-y-6">
          {selectedStep === 1 && (
            <div className="space-y-6">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 1 — Architect a High-Clarity Creative Prompt
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Vague one-line prompts cause generic stock imagery. Great autonomous videos pair
                  four explicit signals: <strong>Format + Length</strong>,{' '}
                  <strong>Core Subject</strong>, <strong>0–3s Hook Tension</strong>, and{' '}
                  <strong>Visual Lighting / Camera Style</strong>.
                </p>
              </div>

              {/* Prompt Diagnostics Against Current Workspace Prompt */}
              <div className="border border-slate-800 bg-slate-950/70 rounded-md p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    Live Readiness Check on Your Current Prompt
                  </span>
                  <span className="font-mono tabular-nums text-slate-400">
                    {readiness.wordCount} words
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="flex items-center gap-2 text-slate-300">
                    {readiness.hasClearSubject ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span>Clear topic &amp; tension (6+ words)</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-300">
                    {readiness.hasVisualCues ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span>Camera, lighting, or medium cues</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-300">
                    {readiness.hasAudienceOrGoal ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span>Viewer goal or educational payoff</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-300">
                    {readiness.hasPacingOrDurationCue ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                    <span>Duration or aspect ratio signal</span>
                  </div>
                </div>
              </div>

              {/* Interactive Prompt Architect Builder */}
              <div className="space-y-3 border-t border-slate-800 pt-4">
                <h3 className="text-xs font-semibold text-amber-400">
                  Interactive 4-Part Prompt Builder
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label className="block text-slate-300">
                    Format &amp; Target Length
                    <textarea
                      rows={2}
                      value={architectFormat}
                      onChange={(e) => setArchitectFormat(e.target.value)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-white resize-none"
                    />
                  </label>
                  <label className="block text-slate-300">
                    Core Subject
                    <textarea
                      rows={2}
                      value={architectSubject}
                      onChange={(e) => setArchitectSubject(e.target.value)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-white resize-none"
                    />
                  </label>
                  <label className="block text-slate-300">
                    Opening Hook Angle
                    <textarea
                      rows={2}
                      value={architectHook}
                      onChange={(e) => setArchitectHook(e.target.value)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-white resize-none"
                    />
                  </label>
                  <label className="block text-slate-300">
                    Visual &amp; Lighting Direction
                    <textarea
                      rows={2}
                      value={architectVisual}
                      onChange={(e) => setArchitectVisual(e.target.value)}
                      className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-white resize-none"
                    />
                  </label>
                </div>

                <div className="p-3 rounded bg-slate-950 border border-slate-800 text-xs text-slate-200 leading-relaxed">
                  {assembledArchitectPrompt}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      onApplyPromptAndConfig({ prompt: assembledArchitectPrompt });
                      onLaunchAutopilotView();
                    }}
                    className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    Send Built Prompt to Autopilot
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={onOpenDiscover}
                    className="px-3.5 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
                  >
                    Research Proven Angles in Discover
                  </button>
                </div>
              </div>

              {/* Blueprint Library */}
              <div className="space-y-3 border-t border-slate-800 pt-4">
                <h3 className="text-xs font-semibold text-white">
                  Studio-Tested Prompt Blueprints (1-Click Load)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {ADVANCED_GUIDE_BLUEPRINTS.map((bp) => (
                    <div
                      key={bp.id}
                      className="p-3.5 rounded-md border border-slate-800 bg-slate-950/70 flex flex-col justify-between space-y-2.5"
                    >
                      <div>
                        <div className="text-xs font-semibold text-white">{bp.name}</div>
                        <div className="text-xs text-amber-400 mt-0.5">{bp.formatLabel}</div>
                        <p className="text-xs text-slate-400 mt-1.5 line-clamp-3 leading-relaxed">
                          {bp.prompt}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onApplyPromptAndConfig({ prompt: bp.prompt });
                          onLaunchAutopilotView();
                        }}
                        className="text-xs font-semibold text-amber-400 hover:underline self-start cursor-pointer"
                      >
                        Load into Autopilot →
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {selectedStep === 2 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 2 — Retention Scripting &amp; Beat Pacing
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Autopilot automatically breaks your brief into 6-second beats so visuals shift
                  before viewer attention drops. Here is what the engine enforces automatically—and
                  how you can refine it when needed:
                </p>
              </div>
              <ul className="space-y-3 text-xs text-slate-300">
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">0–3s Open Loop Hook</strong>
                  Opens with a concrete curiosity gap or visual contradiction rather than generic
                  introductions (&ldquo;In this video...&rdquo;).
                </li>
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">Re-Hook Pattern Interrupts</strong>
                  Every 12–18 seconds introduces a scale shift (wide architecture to macro texture)
                  and a crisp 3–5 word on-screen text anchor.
                </li>
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">Clean Narrative Payoff</strong>
                  Closes cleanly on the actionable insight without rambling outro fluff, preserving
                  completion rate.
                </li>
              </ul>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProduction('storyboard')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Inspect Script &amp; Storyboard ({sceneCount} scenes)
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStep(3)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next: Visual Mix &amp; Voice →
                </button>
              </div>
            </div>
          )}

          {selectedStep === 3 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 3 — Smart Visual Rotation &amp; 24kHz Narration
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  To avoid stale repetition and stay inside your budget cap, StoryFrame rotates AI
                  motion generation, keyframe synthesis, and curated HD footage scene-by-scene.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-4 rounded border border-slate-800 bg-slate-950/70 space-y-1">
                  <div className="font-semibold text-white">Smart Mix Mode (Default)</div>
                  <p className="text-slate-400 leading-relaxed">
                    Allocates generative motion clips on your opening hook and climax beats while
                    pairing crisp custom keyframes elsewhere to stretch your budget.
                  </p>
                </div>
                <div className="p-4 rounded border border-slate-800 bg-slate-950/70 space-y-1">
                  <div className="font-semibold text-white">Uncluttered Subject Framing</div>
                  <p className="text-slate-400 leading-relaxed">
                    Centered subjects with clean margins leave breathing room for 9:16 captions and
                    lower-thirds without covering key visual detail.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProduction('media')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open Image &amp; Voice Tools
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStep(4)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next: Timeline &amp; Audio QA →
                </button>
              </div>
            </div>
          )}

          {selectedStep === 4 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 4 — Timeline Pacing, Magic Box &amp; Audio Mastering
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  While Autopilot produces a ready-to-publish timeline automatically, the{' '}
                  <strong>Scenes &amp; Timeline</strong> editor gives you manual precision when you
                  want custom brand kits, localized dubbing across 8 languages, or shot-by-shot
                  swaps.
                </p>
              </div>
              <ul className="space-y-2.5 text-xs text-slate-300">
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Alternate camera motion (push-in vs pan) across adjacent shots</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Verify lower-third overlays stay under 6 words per beat</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>Regenerate any single weak frame without paying for the full video again</span>
                </li>
              </ul>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProduction('editor')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open Timeline Editor
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStep(5)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next: Master MP4 &amp; Publish →
                </button>
              </div>
            </div>
          )}

          {selectedStep === 5 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 5 — Verified H.264 MP4 Export &amp; Multi-Platform Publishing
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Every finished video compiles via server-side FFmpeg into a broadcast-compatible
                  H.264/AAC MP4 accompanied by word-timed <code>.SRT</code> subtitles, A/B title
                  variants, and channel-specific descriptions.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={onLaunchAutopilotView}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Run Automated Video Creation
                </button>
                <button
                  type="button"
                  onClick={onOpenPublish}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open Publish &amp; Analytics Hub
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
