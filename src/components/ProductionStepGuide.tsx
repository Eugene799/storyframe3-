'use client';

import React, { useMemo, useState } from 'react';
import {
  ADVANCED_GUIDE_BLUEPRINTS,
  analyzePromptReadiness,
} from '@/src/lib/autopilot-engine.ts';
import {
  getNextProductionAction,
  type getProductionGuideProgress,
} from '@/src/lib/production-guide.ts';
import type { QualityGateIssue } from '@/src/lib/production-quality-gate.ts';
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
  activeProjectTitle: string | null;
  hasActiveProject: boolean;
  onApplyPromptAndConfig: (config: {
    prompt: string;
    title?: string;
  }) => void;
  progress: ReturnType<typeof getProductionGuideProgress>;
  qualityGateStatus: 'checking' | 'passed' | 'issues' | 'unavailable';
  qualityGateIssues: QualityGateIssue[];
  qualityGateError: string | null;
  canRefreshQualityGate: boolean;
  onRefreshQualityGate: () => void;
  onLaunchAutopilotView: () => void;
  onOpenDiscover: () => void;
  onOpenPipeline: () => void;
  onOpenProduction: (
    subTab: 'storyboard' | 'editor' | 'images' | 'voice' | 'captions' | 'render'
  ) => void;
  onOpenPublish: () => void;
}

type GuideStepId = 1 | 2 | 3 | 4 | 5 | 6;

export default function ProductionStepGuide({
  prompt,
  activeProjectTitle,
  hasActiveProject,
  onApplyPromptAndConfig,
  progress,
  qualityGateStatus,
  qualityGateIssues,
  qualityGateError,
  canRefreshQualityGate,
  onRefreshQualityGate,
  onLaunchAutopilotView,
  onOpenDiscover,
  onOpenPipeline,
  onOpenProduction,
  onOpenPublish,
}: ProductionStepGuideProps) {
  const [selectedStep, setSelectedStep] = useState<GuideStepId>(1);
  const { sceneCount, visualSceneCount, voiceSceneCount, qualityGatePassed } = progress;

  // Interactive 4-part Prompt Architect inputs (for Step 1)
  const [architectSubject, setArchitectSubject] = useState('');
  const [architectHook, setArchitectHook] = useState('');
  const [architectVisual, setArchitectVisual] = useState('');
  const [architectFormat, setArchitectFormat] = useState('');

  const readiness = useMemo(() => analyzePromptReadiness(prompt), [prompt]);

  const assembledArchitectPrompt = useMemo(() => {
    const parts = [
      architectFormat.trim(),
      architectSubject.trim() ? `explaining ${architectSubject.trim()}.` : '',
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
      title: 'Idea & brief',
      subtitle: 'Shape the subject, hook and visual direction',
      icon: Wand2,
    },
    {
      id: 2,
      title: 'Script & storyboard',
      subtitle: 'Build the narrative and scene plan',
      icon: Compass,
    },
    {
      id: 3,
      title: 'Visuals & voice',
      subtitle: 'Create scene artwork and narration',
      icon: Clapperboard,
    },
    {
      id: 4,
      title: 'Timeline & quality check',
      subtitle: 'Review pacing, captions and blockers',
      icon: SlidersHorizontal,
    },
    {
      id: 5,
      title: 'Render',
      subtitle: 'Compile and review the master video',
      icon: Share2,
    },
    {
      id: 6,
      title: 'Publish',
      subtitle: 'Prepare distribution and verify delivery',
      icon: Share2,
    },
  ];

  const completedStepCount = progress.statuses.filter((status) => status === 'complete').length;
  const nextAction = getNextProductionAction({
    hasProject: hasActiveProject,
    statuses: progress.statuses,
    qualityIssueCount: qualityGateIssues.length,
    sceneCount,
  });
  const openNextAction = () => {
    if (nextAction.target === 'brief') setSelectedStep(1);
    else if (nextAction.target === 'pipeline') onOpenPipeline();
    else if (nextAction.target === 'publish') onOpenPublish();
    else onOpenProduction(nextAction.target);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-amber-400">
            Production workspace
          </p>
          <h1
            className="text-2xl sm:text-3xl font-bold text-white tracking-tight"
            style={{ textWrap: 'balance' }}
          >
            From idea to published video
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
            Follow the production milestones in order. Progress reflects the active project&apos;s
            saved brief, script, scenes, quality check, render and publishing jobs.
          </p>
        </div>

        <button
          type="button"
          onClick={onLaunchAutopilotView}
          className="px-4 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          Open Autopilot
        </button>
      </div>

      <section
        aria-label="Production progress"
        className="rounded-lg border border-slate-800 bg-slate-900/60 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              {hasActiveProject ? activeProjectTitle || 'Untitled project' : 'New production'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {hasActiveProject
                ? `${completedStepCount} of ${STEPS.length} milestones complete`
                : 'Start with a brief, then your project progress will appear here.'}
            </p>
          </div>
        </div>
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-800"
          role="progressbar"
          aria-label="Production milestones complete"
          aria-valuemin={0}
          aria-valuemax={STEPS.length}
          aria-valuenow={completedStepCount}
        >
          <div
            className="h-full rounded-full bg-amber-400 transition-all"
            style={{ width: `${(completedStepCount / STEPS.length) * 100}%` }}
          />
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
          <div>
            <p className="text-xs font-semibold text-amber-400">Suggested next action</p>
            <p className="mt-1 text-xs text-slate-300">{nextAction.reason}</p>
          </div>
          <button
            type="button"
            onClick={openNextAction}
            className="px-3 py-2 rounded-md border border-slate-700 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
          >
            {nextAction.label}
          </button>
        </div>
      </section>

      {/* Production milestone navigator + workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Navigation Column */}
        <div className="lg:col-span-4 border border-slate-800 bg-slate-900/60 rounded-lg p-3 space-y-1.5">
          {STEPS.map((step) => {
            const Icon = step.icon;
            const active = selectedStep === step.id;
            const status = progress.statuses[step.id - 1];
            const done = status === 'complete';
            const statusLabel = done ? 'Complete' : status === 'in_progress' ? 'In progress' : 'Not started';
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setSelectedStep(step.id)}
                aria-pressed={active}
                aria-label={`${step.title}: ${statusLabel}`}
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
                  <div className={`text-[11px] mt-1 ${done ? 'text-emerald-400' : 'text-slate-500'}`}>
                    {statusLabel}
                  </div>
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
                  Stage 1 — Shape the production brief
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
                    Current Autopilot draft readiness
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
                  Brief builder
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
                    disabled={!architectSubject.trim()}
                    onClick={() => {
                      onApplyPromptAndConfig({ prompt: assembledArchitectPrompt });
                      onLaunchAutopilotView();
                    }}
                    className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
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
                  Stage 2 — Script and storyboard
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Review the saved script and storyboard for the active project. If scenes have
                  not been created, check the pipeline for progress or a failed stage. If there is
                  no pipeline to resume, starting in Autopilot creates a new project.
                </p>
              </div>
              <ul className="space-y-3 text-xs text-slate-300">
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">0–3s Open Loop Hook</strong>
                  Check that the opening introduces the subject and gives viewers a reason to continue.
                </li>
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">Re-Hook Pattern Interrupts</strong>
                  Review transitions and visuals for pacing and clarity.
                </li>
                <li className="p-3.5 rounded border border-slate-800 bg-slate-950/70">
                  <strong className="text-white block mb-1">Clean Narrative Payoff</strong>
                  Confirm the ending delivers on the promise of the opening.
                </li>
              </ul>
              <div className="flex flex-wrap gap-3">
                {hasActiveProject && sceneCount === 0 && (
                  <button
                    type="button"
                    onClick={onOpenPipeline}
                    className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                  >
                    Check production pipeline
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenProduction('storyboard')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Inspect Script &amp; Storyboard ({progress.loadedSceneCount} loaded scenes)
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
                  Stage 3 — Visuals and voice
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Create or review scene visuals and narration using the tools available for this
                  project. The counts below reflect media already saved to its scenes.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-4 rounded border border-slate-800 bg-slate-950/70 space-y-1">
                  <div className="font-semibold text-white">Scene visuals</div>
                  <p className="text-slate-400 leading-relaxed">
                    {visualSceneCount} of {sceneCount} scenes have an image or video visual.
                  </p>
                </div>
                {hasActiveProject && !progress.allScenesLoaded && (
                  <p className="text-xs text-amber-300">
                    {progress.verifiedSceneCount === null
                      ? 'Scene totals could not be verified yet. Refresh the quality check before relying on these loaded-scene counts.'
                      : `The workspace loaded ${progress.loadedSceneCount} of ${sceneCount} scenes. ${progress.mediaCountsVerified ? 'The counts above cover all saved scenes, but the storyboard and timeline show only loaded scenes.' : 'Media readiness cannot be confirmed from this partial view.'}`}
                  </p>
                )}
                <div className="p-4 rounded border border-slate-800 bg-slate-950/70 space-y-1">
                  <div className="font-semibold text-white">Narration audio</div>
                  <p className="text-slate-400 leading-relaxed">
                    {voiceSceneCount} of {sceneCount} scenes have saved narration audio.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProduction('images')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open image tools
                </button>
                <button
                  type="button"
                  onClick={() => onOpenProduction('voice')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open voice tools
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStep(4)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next: Timeline &amp; quality check →
                </button>
              </div>
            </div>
          )}

          {selectedStep === 4 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 4 — Timeline and quality check
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Review scene order, pacing, narration and captions in the timeline. The quality
                  gate reports saved project issues when its results are available.
                </p>
              </div>
              <ul className="space-y-2.5 text-xs text-slate-300">
                <li className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{sceneCount} scene(s) in the active project</span>
                </li>
                <li className="flex items-center gap-2.5">
                  {qualityGatePassed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <span>
                    {qualityGateStatus === 'checking'
                      ? 'Checking quality gate'
                      : qualityGateStatus === 'passed'
                        ? 'Quality gate passed'
                        : qualityGateStatus === 'issues'
                          ? 'Quality gate has issues to review'
                          : 'Quality gate results unavailable'}
                  </span>
                </li>
                <li className="flex items-center gap-2.5">
                  <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>Check scene visuals, narration and caption timing before rendering</span>
                </li>
              </ul>
              {qualityGateError && (
                <p role="alert" className="rounded border border-rose-800 bg-rose-950/40 p-3 text-xs text-rose-200">
                  Could not load quality results: {qualityGateError}
                </p>
              )}
              {qualityGateIssues.length > 0 && (
                <div className="rounded border border-rose-800/70 bg-rose-950/30 p-4 text-xs text-rose-100">
                  <p className="font-semibold">Quality blockers ({qualityGateIssues.length})</p>
                  <ul className="mt-2 space-y-1">
                    {qualityGateIssues.slice(0, 3).map((issue, index) => (
                      <li key={`${issue.code}-${issue.sceneNumber ?? 'project'}-${index}`}>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                  {qualityGateIssues.length > 3 && (
                    <p className="mt-2 text-rose-200/80">Open the timeline to review the full list.</p>
                  )}
                </div>
              )}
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
                  onClick={() => onOpenProduction('captions')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open caption QA
                </button>
                {canRefreshQualityGate && (
                  <button
                    type="button"
                    onClick={onRefreshQualityGate}
                    disabled={qualityGateStatus === 'checking'}
                    className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    Refresh quality check
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedStep(5)}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Next: Render →
                </button>
              </div>
            </div>
          )}

          {selectedStep === 5 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">
                  Stage 5 — Render the master video
                </h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Track the project’s render jobs and download a completed output from the render
                  queue. Run production from Autopilot if a render has not been created yet.
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProduction('render')}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Open render queue
                </button>
                <button
                  type="button"
                  onClick={onLaunchAutopilotView}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Open Autopilot
                </button>
              </div>
            </div>
          )}
          {selectedStep === 6 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-lg font-bold text-white">Stage 6 — Prepare and publish</h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Review the project’s publishing jobs and connection status before distributing.
                  A completed publication is counted only after a job reports success.
                </p>
              </div>
              <div className="p-4 rounded border border-slate-800 bg-slate-950/70 text-xs text-slate-300">
                {progress.published
                  ? 'A publishing job has completed successfully.'
                  : progress.hasPublishJob
                    ? 'Publishing activity exists, but no successful publication is recorded yet.'
                    : 'No publishing job is recorded for this project yet.'}
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={onOpenPublish}
                  className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
                >
                  Open publishing
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedStep(1)}
                  className="px-4 py-2 rounded-md border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
                >
                  Back to production overview
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
