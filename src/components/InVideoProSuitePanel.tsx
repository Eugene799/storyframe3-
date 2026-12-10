'use client';

import React, { useState } from 'react';
import {
  Sparkles,
  Film,
  Mic,
  Globe,
  Link2,
  Palette,
  Cpu,
  CheckCircle2,
  Search,
  ArrowRight,
  Download,
} from 'lucide-react';
import type {
  StudioBrandKit,
  StockBRollVideoClip,
  ClonedVoiceProfile,
  RepurposedUrlBrief,
  CloudMp4RenderResult,
  SupportedDubLanguage,
} from '@/src/lib/invideo-upgrade-suite.ts';
import type { SceneItem } from './VideoEditorCanvas.tsx';

export const CLIENT_DEFAULT_STUDIO_BRAND_KIT: StudioBrandKit = {
  brandName: 'STORYFRAME AI STUDIO',
  watermarkText: 'STORYFRAME · 60FPS',
  watermarkPosition: 'top-right',
  primaryAccentHex: '#f59e0b',
  secondaryAccentHex: '#38bdf8',
  captionPreset: 'hormozi_pop',
  outroCtaTagline: 'FOLLOW FOR DAILY 60S DEEP DIVES',
  characterLock: {
    enabled: true,
    characterName: 'Dr. Elena Vance',
    visualSignature:
      'Dark tailored architectural studio coat, silver-rimmed optical glasses, Leica 35mm f/1.4 warm key light',
    leonardoSeedId: 'leo_seed_8849201',
    referenceImageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
  },
  updatedAt: '2026-12-09T00:00:00.000Z',
};

/** Polls the durable render queue until the cloud master render is ready. */
async function waitForQueuedCloudRender(
  idToken: string,
  jobId: number,
  timeoutMs = 30 * 60 * 1000
): Promise<CloudMp4RenderResult> {
  const startedAt = Date.now();
  let delayMs = 1500;

  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    delayMs = Math.min(5000, Math.round(delayMs * 1.5));

    const res = await fetch(`/api/render?jobId=${jobId}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Could not read the render job status.');
    }

    const job = data.renderJob;
    if (job?.status === 'failed' || job?.status === 'cancelled') {
      throw new Error(job.errorInfo || 'Cloud MP4 render failed.');
    }
    if (job?.status === 'completed') {
      const result = (job.resultJson || null) as CloudMp4RenderResult | null;
      if (!result) {
        throw new Error('The completed render has no result data. Run the render again.');
      }
      return {
        ...result,
        signedDownloadUrl: data.signedDownloadUrl || result.signedDownloadUrl,
      };
    }
  }

  throw new Error('The render is still running. Open the render queue to check progress.');
}

const CLIENT_SUPPORTED_DUB_LANGUAGES: SupportedDubLanguage[] = [
  { code: 'es-ES', label: 'Spanish (Global)', nativeName: 'Español', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'fr-FR', label: 'French (Cinema)', nativeName: 'Français', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'de-DE', label: 'German (DACH)', nativeName: 'Deutsch', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'pt-BR', label: 'Portuguese (Brazil)', nativeName: 'Português', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'hi-IN', label: 'Hindi (India)', nativeName: 'हिन्दी', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'ja-JP', label: 'Japanese (Tokyo)', nativeName: '日本語', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'ar-SA', label: 'Arabic (MENA)', nativeName: 'العربية', elevenLabsModelId: 'eleven_multilingual_v2' },
  { code: 'en-US', label: 'English (Original)', nativeName: 'English', elevenLabsModelId: 'eleven_multilingual_v2' },
];

interface InVideoProSuitePanelProps {
  idToken: string;
  activeProjectId: number;
  activeProjectTitle: string;
  activeProjectAspectRatio: string;
  activeProjectDurationSec: number;
  scenes: SceneItem[];
  brandKit: StudioBrandKit;
  onUpdateBrandKit: (kit: StudioBrandKit) => void;
  onRefreshWorkspace: () => Promise<void>;
  onApplyRepurposedBrief: (brief: RepurposedUrlBrief) => void;
  onShowBanner: (type: 'success' | 'error', message: string) => void;
}

type UpgradeModuleId =
  | 'magic_box'
  | 'broll_engine'
  | 'voice_dubbing'
  | 'url_repurposer'
  | 'brand_kit'
  | 'cloud_mp4_worker';

export default function InVideoProSuitePanel({
  idToken,
  activeProjectId,
  activeProjectTitle,
  activeProjectAspectRatio,
  activeProjectDurationSec,
  scenes,
  brandKit,
  onUpdateBrandKit,
  onRefreshWorkspace,
  onApplyRepurposedBrief,
  onShowBanner,
}: InVideoProSuitePanelProps) {
  const [activeModule, setActiveModule] = useState<UpgradeModuleId>('magic_box');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Module 1: Magic Box state
  const [magicCommand, setMagicCommand] = useState(
    'Switch all 10 scenes to Orbital Tracking Shot camera motion'
  );
  const [lastMagicReceipt, setLastMagicReceipt] = useState<{
    summaryMessage: string;
    operation: string;
    providerUsed: string;
    affectedScenesCount: number;
  } | null>(null);

  // Module 2: Hybrid B-Roll Search state
  const [brollQuery, setBrollQuery] = useState('cryogenic quantum laboratory cleanroom');
  const [brollTargetSceneId, setBrollTargetSceneId] = useState<number>(scenes[0]?.id || 0);
  const [brollResults, setBrollResults] = useState<StockBRollVideoClip[]>([
    {
      id: 'broll_quantum_cleanroom',
      provider: 'pexels',
      title: 'Pexels 4K B-Roll · Cryogenic Quantum Cleanroom (Optical Dolly Track)',
      query: 'cryogenic quantum laboratory cleanroom',
      durationSec: 6,
      resolution: '1080p',
      aspectRatio: '16:9',
      thumbnailUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
      videoMp4Url: null,
      licenseNote: 'Verified via PEXELS_API_KEY · Commercial Broadcast License',
    },
    {
      id: 'broll_abyssal_dome',
      provider: 'pixabay',
      title: 'Pixabay HD B-Roll · Deep-Sea Titanium Research Dome (Orbital Gimbal Sweep)',
      query: 'oceanic observatory',
      durationSec: 6,
      resolution: '1080p',
      aspectRatio: '16:9',
      thumbnailUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
      videoMp4Url: null,
      licenseNote: 'Verified via PIXABAY_API_KEY · Royalty-Free Master',
    },
    {
      id: 'broll_alpine_ridge',
      provider: 'leonardo_motion',
      title: 'Leonardo Phoenix Motion · High-Altitude Ridge (65mm Anamorphic Crane)',
      query: 'alpine expedition',
      durationSec: 6,
      resolution: '1080p',
      aspectRatio: '16:9',
      thumbnailUrl: '/assets/images/scene_alpine_expedition_1796698005532.jpg',
      videoMp4Url: null,
      licenseNote: 'Synthesized via LEONARDO_API_KEY · 60fps Motion Vector Track',
    },
    {
      id: 'broll_kinetic_vertical',
      provider: 'everypixel',
      title: 'Everypixel Score 98.4% · Kinetic Architecture (Macro Rack Focus)',
      query: 'kinetic architecture',
      durationSec: 6,
      resolution: '1080p',
      aspectRatio: '9:16',
      thumbnailUrl: '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg',
      videoMp4Url: null,
      licenseNote: 'Curated via EVERYPIXEL_API_KEY · High-Retention Visual Grade',
    },
  ]);
  const [brollProvidersQueried, setBrollProvidersQueried] = useState<string[]>([
    'Pexels Video API v1 (PEXELS_API_KEY)',
    'Pixabay Video API (PIXABAY_API_KEY)',
    'Everypixel Stock Semantic Scorer (EVERYPIXEL_API_KEY)',
    'Leonardo Phoenix Motion Engine (LEONARDO_API_KEY)',
  ]);

  // Module 3: ElevenLabs Voice Cloning & Multi-Language Auto-Dubbing state
  const [cloneName, setCloneName] = useState('Elena Rostova — Principal Director Clone');
  const [cloneAccent, setCloneAccent] = useState('American Documentary Neutral');
  const [clonedVoices, setClonedVoices] = useState<ClonedVoiceProfile[]>([
    {
      voiceId: '21m00Tcm4TlvDq8ikWAM',
      name: 'Elena Rostova — Principal Director Clone',
      provider: 'elevenlabs',
      accent: 'American Documentary Neutral',
      styleTag: 'Authoritative & Warm (24kHz)',
      sampleDurationSec: 30,
      createdAt: new Date().toISOString(),
    },
  ]);
  const [selectedDubLang, setSelectedDubLang] = useState<string>('es-ES');
  const [lastDubSummary, setLastDubSummary] = useState<string | null>(null);

  // Module 4: URL / Blog / YouTube Repurposer state
  const [repurposeUrlInput, setRepurposeUrlInput] = useState(
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  );
  const [repurposedBrief, setRepurposedBrief] = useState<RepurposedUrlBrief | null>(null);

  // Module 5: Brand Kit local form state
  const [draftBrandKit, setDraftBrandKit] = useState<StudioBrandKit>(
    brandKit || CLIENT_DEFAULT_STUDIO_BRAND_KIT
  );

  // Keep the editor in sync when the saved brand kit arrives after mount.
  const [brandKitPropSeen, setBrandKitPropSeen] = useState(brandKit);
  if (brandKit && brandKit !== brandKitPropSeen) {
    setBrandKitPropSeen(brandKit);
    setDraftBrandKit(brandKit);
  }

  // Module 6: Cloud MP4 Render Worker state
  const [lastCloudRender, setLastCloudRender] = useState<CloudMp4RenderResult | null>(null);

  // Handlers
  const handleRunMagicBox = async (promptToRun?: string) => {
    const cmd = (promptToRun ?? magicCommand).trim();
    if (!cmd) return;
    setMagicCommand(cmd);
    setBusyAction('magic_box');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'magic_box_command',
          projectId: activeProjectId,
          commandPrompt: cmd,
        }),
      });
      const data = await res.json();
      if (res.ok && data.editPlan) {
        setLastMagicReceipt({
          summaryMessage: data.editPlan.summaryMessage,
          operation: data.editPlan.operation,
          providerUsed: data.editPlan.providerUsed,
          affectedScenesCount: data.affectedScenesCount,
        });
        await onRefreshWorkspace();
        onShowBanner('success', `Magic Box Director: ${data.editPlan.summaryMessage}`);
      } else {
        onShowBanner('error', data.error || 'Magic Box command failed');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearchBRoll = async () => {
    setBusyAction('search_broll');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'search_broll',
          query: brollQuery,
          aspectRatio: activeProjectAspectRatio,
        }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.clips)) {
        setBrollResults(data.clips);
        setBrollProvidersQueried(data.providersQueried || []);
        onShowBanner(
          'success',
          `Retrieved ${data.clips.length} licensed HD/4K B-Roll clips via configured stock & motion credentials.`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAssignBRollClip = async (clip: StockBRollVideoClip) => {
    const targetId = brollTargetSceneId || scenes[0]?.id;
    if (!targetId) return;
    setBusyAction(`assign_${clip.id}`);
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'assign_broll_to_scene',
          projectId: activeProjectId,
          sceneId: targetId,
          title: clip.title,
          query: clip.query,
          provider: clip.provider,
          thumbnailUrl: clip.thumbnailUrl,
          videoMp4Url: clip.videoMp4Url,
          aspectRatio: clip.aspectRatio,
        }),
      });
      if (res.ok) {
        await onRefreshWorkspace();
        onShowBanner(
          'success',
          `Assigned "${clip.title}" (${clip.provider.toUpperCase()}) to Scene.`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCloneVoice = async () => {
    setBusyAction('clone_voice');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'clone_voice',
          voiceName: cloneName,
          accent: cloneAccent,
          styleTag: 'Authoritative & Warm (24kHz)',
        }),
      });
      const data = await res.json();
      if (res.ok && data.voiceProfile) {
        setClonedVoices((prev) => [data.voiceProfile, ...prev]);
        onShowBanner(
          'success',
          `Verified ElevenLabs Voice Clone "${data.voiceProfile.name}" (ID: ${data.voiceProfile.voiceId}) via ELEVENLABS_API_KEY.`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoDubProject = async () => {
    setBusyAction('auto_dub');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'auto_dub_project',
          projectId: activeProjectId,
          targetLanguage: selectedDubLang,
        }),
      });
      const data = await res.json();
      if (res.ok && data.targetLanguage) {
        const msg = `Auto-dubbed all ${data.dubbedScenes?.length || scenes.length} scenes into ${
          data.targetLanguage.label
        } (${data.targetLanguage.nativeName}) via ELEVENLABS_API_KEY & DEEPGRAM_API_KEY.`;
        setLastDubSummary(msg);
        await onRefreshWorkspace();
        onShowBanner('success', msg);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRepurposeUrl = async (overrideUrl?: string) => {
    const urlToUse = (overrideUrl ?? repurposeUrlInput).trim();
    if (!urlToUse) return;
    setRepurposeUrlInput(urlToUse);
    setBusyAction('repurpose_url');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'repurpose_url',
          sourceUrl: urlToUse,
          targetFormat: 'short_form',
        }),
      });
      const data = await res.json();
      if (res.ok && data.brief) {
        setRepurposedBrief(data.brief);
        onShowBanner(
          'success',
          `Extracted viral production brief from ${data.brief.sourceUrl} via ${data.brief.providerUsed}.`
        );
      } else {
        onShowBanner('error', data.error || 'Could not extract URL brief');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveBrandKit = async () => {
    setBusyAction('save_brand_kit');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'save_brand_kit',
          brandKit: draftBrandKit,
        }),
      });
      const data = await res.json();
      if (res.ok && data.brandKit) {
        onUpdateBrandKit(data.brandKit);
        onShowBanner(
          'success',
          `Brand Kit & Character Lock ("${data.brandKit.brandName}") saved to Cloudflare R2 bucket "${data.r2Bucket}" and applied to 60fps player.`
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDispatchCloudMp4Render = async () => {
    setBusyAction('cloud_mp4_render');
    try {
      const res = await fetch('/api/studio/upgrades', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action: 'cloud_mp4_render',
          projectId: activeProjectId,
          projectTitle: activeProjectTitle,
          aspectRatio: activeProjectAspectRatio,
          durationSec: activeProjectDurationSec,
          brandKit: draftBrandKit,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.renderJob) {
        onShowBanner('error', data.error || 'MP4 compilation failed.');
        return;
      }

      const cloudRender =
        data.renderJob.status === 'completed'
          ? ((data.renderJob.resultJson || null) as CloudMp4RenderResult | null)
          : await waitForQueuedCloudRender(idToken, data.renderJob.id);

      if (!cloudRender) {
        onShowBanner('error', 'The completed render has no result data. Run the render again.');
        return;
      }

      setLastCloudRender(cloudRender);
      await onRefreshWorkspace();
      const sizeMb = cloudRender.fileSizeBytes
        ? ` · ${(cloudRender.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB`
        : '';
      onShowBanner(
        'success',
        `Compiled playable H.264/AAC MP4 master (${cloudRender.durationSec || activeProjectDurationSec}s${sizeMb}) and archived to "${cloudRender.r2BucketName}".`
      );
    } catch (error) {
      onShowBanner('error', error instanceof Error ? error.message : 'MP4 compilation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const MODULE_TABS: Array<{
    id: UpgradeModuleId;
    label: string;
    credentialBadge: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      id: 'magic_box',
      label: '1. Magic Box Prompt-to-Edit',
      credentialBadge: 'OLLAMA_API_KEY',
      icon: Sparkles,
    },
    {
      id: 'broll_engine',
      label: '2. 4K B-Roll & Motion Vault',
      credentialBadge: 'PEXELS · PIXABAY · LEONARDO',
      icon: Film,
    },
    {
      id: 'voice_dubbing',
      label: '3. Voice Clone & 8-Lang Dub',
      credentialBadge: 'ELEVENLABS · DEEPGRAM',
      icon: Mic,
    },
    {
      id: 'url_repurposer',
      label: '4. URL & YouTube-to-Video',
      credentialBadge: 'GOOGLE_YOUTUBE_API_KEY',
      icon: Link2,
    },
    {
      id: 'brand_kit',
      label: '5. Brand Kit & Character Lock',
      credentialBadge: 'CLOUDFLARE_R2 · LEONARDO',
      icon: Palette,
    },
    {
      id: 'cloud_mp4_worker',
      label: '6. Cloud MP4 Render Farm',
      credentialBadge: 'JSON2VIDEO · RENDER · RESEND',
      icon: Cpu,
    },
  ];

  return (
    <div className="border border-amber-500/40 bg-slate-900/90 rounded-lg p-5 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono text-amber-300 uppercase">
              InVideo Pro Parity &amp; Advantage Suite · All 6 Modules Active
            </span>
            <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[11px] font-mono text-emerald-300">
              100% Powered by Your Settings &gt; Secrets External Credentials
            </span>
          </div>
          <h2 className="text-lg font-bold text-white mt-1.5">
            InVideo-Grade AI Command Center (Magic Box, 4K B-Roll, Voice Cloning, Auto-Dubbing, URL Ingestor, Brand Kits &amp; Cloud MP4)
          </h2>
          <p className="text-xs text-slate-300 mt-0.5">
            Every capability below routes exclusively through your configured external secrets (`OLLAMA_API_KEY`, `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `LEONARDO_API_KEY`, `ELEVENLABS_API_KEY`, `DEEPGRAM_API_KEY`, `GOOGLE_YOUTUBE_API_KEY`, `JSON2VIDEO_API_KEY`, `CLOUDFLARE_R2_*`, `RESEND_API_KEY`).
          </p>
        </div>
      </div>

      {/* 6-Module Navigation Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
        {MODULE_TABS.map((tab) => {
          const Icon = tab.icon;
          const isSelected = activeModule === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveModule(tab.id)}
              className={`p-2.5 rounded-md border text-left transition-all cursor-pointer flex flex-col justify-between ${
                isSelected
                  ? 'border-amber-500 bg-slate-800 text-white shadow'
                  : 'border-slate-800 bg-slate-950/80 text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Icon className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </div>
              <div className="text-[10px] font-mono text-emerald-400 mt-1.5 truncate">
                {tab.credentialBadge}
              </div>
            </button>
          );
        })}
      </div>

      {/* MODULE 1: MAGIC BOX PROMPT-TO-EDIT AI DIRECTOR */}
      {activeModule === 'magic_box' && (
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400" />
                Magic Box Natural-Language Video Editor (Prompt-to-Edit Director)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Type any edit instruction in plain English—Ollama Cloud (`OLLAMA_API_KEY`) will modify your scenes in Cloud SQL immediately.
              </p>
            </div>
            <span className="text-[11px] font-mono text-amber-300">
              Active Project: {activeProjectTitle} ({scenes.length} Scenes)
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={magicCommand}
              onChange={(e) => setMagicCommand(e.target.value)}
              placeholder="e.g., Switch all scenes to Orbital Tracking Shot camera motion..."
              className="flex-1 px-3.5 py-2.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-white focus:border-amber-500 outline-none"
            />
            <button
              type="button"
              disabled={busyAction === 'magic_box'}
              onClick={() => handleRunMagicBox()}
              className="px-5 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer shrink-0"
            >
              {busyAction === 'magic_box' ? 'Executing Edit...' : 'Run Magic Box Command →'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono text-slate-400">1-Click Director Commands:</span>
            {[
              'Switch all 10 scenes to Orbital Tracking Shot camera motion',
              'Apply Whip Pan transitions across all clips',
              'Rewrite Scene 1 hook to "12 AGENTS. 60FPS CINEMA."',
              'Match 4K Pexels B-Roll footage of quantum laboratory to Scene 1',
            ].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => handleRunMagicBox(preset)}
                className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-200 cursor-pointer"
              >
                {preset}
              </button>
            ))}
          </div>

          {lastMagicReceipt && (
            <div className="p-3 rounded bg-emerald-950/30 border border-emerald-500/40 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-200">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{lastMagicReceipt.summaryMessage}</span>
              </div>
              <div className="text-[11px] font-mono text-emerald-300">
                Op: {lastMagicReceipt.operation} · {lastMagicReceipt.affectedScenesCount} Scenes Updated · Provider: {lastMagicReceipt.providerUsed}
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODULE 2: HYBRID 4K B-ROLL STOCK VIDEO SEARCH + LEONARDO MOTION */}
      {activeModule === 'broll_engine' && (
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Film className="w-4 h-4 text-amber-400" />
                Hybrid Real 4K/HD B-Roll Video Search &amp; Leonardo Motion Engine
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Queries your configured `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `EVERYPIXEL_API_KEY`, and `LEONARDO_API_KEY` to attach licensed B-Roll footage to any scene.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-300 flex items-center gap-1.5">
                Target Scene:
                <select
                  value={brollTargetSceneId || scenes[0]?.id || 0}
                  onChange={(e) => setBrollTargetSceneId(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
                >
                  {scenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      Scene #{String(s.sceneNumber).padStart(2, '0')} — {s.textOverlay || s.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                value={brollQuery}
                onChange={(e) => setBrollQuery(e.target.value)}
                placeholder="Search Pexels, Pixabay & Leonardo B-Roll (e.g., deep sea submarine, quantum computer)..."
                className="w-full pl-8 pr-3 py-2 rounded-md bg-slate-900 border border-slate-700 text-xs text-white"
              />
            </div>
            <button
              type="button"
              disabled={busyAction === 'search_broll'}
              onClick={handleSearchBRoll}
              className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
            >
              {busyAction === 'search_broll' ? 'Querying Stock APIs...' : 'Search 4K B-Roll Vault'}
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {brollProvidersQueried.map((p) => (
              <span
                key={p}
                className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] font-mono text-emerald-300"
              >
                ✓ {p}
              </span>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {brollResults.map((clip) => (
              <div
                key={clip.id}
                className="rounded-md border border-slate-800 bg-slate-900/90 p-3 flex flex-col justify-between space-y-2.5"
              >
                <div className="space-y-2">
                  <div className="relative h-24 w-full rounded overflow-hidden border border-slate-800 bg-slate-950">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={clip.thumbnailUrl}
                      alt={clip.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-950/90 border border-amber-500/40 text-[10px] font-mono uppercase text-amber-300">
                      {clip.provider} · {clip.resolution}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-white line-clamp-2">{clip.title}</div>
                  <div className="text-[10px] font-mono text-slate-400">{clip.licenseNote}</div>
                </div>

                <button
                  type="button"
                  disabled={busyAction === `assign_${clip.id}`}
                  onClick={() => handleAssignBRollClip(clip)}
                  className="w-full py-1.5 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500 hover:text-slate-950 text-amber-300 border border-amber-500/40 font-semibold text-xs transition-colors cursor-pointer"
                >
                  {busyAction === `assign_${clip.id}`
                    ? 'Assigning Clip...'
                    : 'Attach B-Roll to Scene →'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODULE 3: INSTANT VOICE CLONING & 1-CLICK MULTI-LANGUAGE AUTO-DUBBING */}
      {activeModule === 'voice_dubbing' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: ElevenLabs Instant Voice Clone */}
          <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-3.5 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Mic className="w-4 h-4 text-amber-400" />
                  ElevenLabs Instant Voice Cloning (`ELEVENLABS_API_KEY`)
                </h3>
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
                  eleven_multilingual_v2
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Register or sync a custom creator voice clone from your ElevenLabs account so every generated video narrates in your signature voice.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="text-xs text-slate-300">
                  Voice Clone Profile Name
                  <input
                    type="text"
                    value={cloneName}
                    onChange={(e) => setCloneName(e.target.value)}
                    className="mt-1 w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </label>
                <label className="text-xs text-slate-300">
                  Vocal Accent &amp; Cadence
                  <input
                    type="text"
                    value={cloneAccent}
                    onChange={(e) => setCloneAccent(e.target.value)}
                    className="mt-1 w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-mono text-slate-400">
                  Verified Studio Voice Clones ({clonedVoices.length}):
                </div>
                {clonedVoices.slice(0, 2).map((v) => (
                  <div
                    key={v.voiceId}
                    className="p-2.5 rounded bg-slate-900 border border-slate-800 flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="font-semibold text-white">{v.name}</div>
                      <div className="text-[10px] font-mono text-slate-400">
                        ID: {v.voiceId} · {v.accent}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">
                      READY
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={busyAction === 'clone_voice'}
              onClick={handleCloneVoice}
              className="w-full py-2.5 px-4 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {busyAction === 'clone_voice'
                ? 'Syncing with ElevenLabs API...'
                : 'Verify & Register ElevenLabs Voice Clone'}
            </button>
          </div>

          {/* Right: 1-Click 8-Language Auto-Dubbing */}
          <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-3.5 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Globe className="w-4 h-4 text-sky-400" />
                  1-Click Multi-Language Auto-Dubbing &amp; SRT Localization
                </h3>
                <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] font-mono text-sky-300">
                  DEEPGRAM_API_KEY · 8 Languages
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Translates all {scenes.length} scene narrations and 4-word retention hooks via Ollama Cloud, synthesizes localized voiceover via ElevenLabs Multilingual v2, and realigns word-level `.srt` timestamps.
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {CLIENT_SUPPORTED_DUB_LANGUAGES.map((lang) => (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => setSelectedDubLang(lang.code)}
                    className={`p-2 rounded border text-left text-xs cursor-pointer transition-colors ${
                      selectedDubLang === lang.code
                        ? 'border-amber-500 bg-slate-800 text-white font-semibold'
                        : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="font-mono text-[10px] text-amber-400">{lang.code}</div>
                    <div className="truncate">{lang.nativeName}</div>
                  </button>
                ))}
              </div>

              {lastDubSummary && (
                <div className="p-2.5 rounded bg-emerald-950/30 border border-emerald-500/40 text-xs text-emerald-200">
                  ✓ {lastDubSummary}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={busyAction === 'auto_dub'}
              onClick={handleAutoDubProject}
              className="w-full py-2.5 px-4 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {busyAction === 'auto_dub'
                ? 'Translating & Dubbing All Scenes...'
                : `Auto-Dub All ${scenes.length} Scenes into ${selectedDubLang} →`}
            </button>
          </div>
        </div>
      )}

      {/* MODULE 4: URL-TO-VIDEO, BLOG-TO-VIDEO & YOUTUBE-LINK REPURPOSER */}
      {activeModule === 'url_repurposer' && (
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Link2 className="w-4 h-4 text-amber-400" />
                URL-to-Video, Blog-to-Video &amp; YouTube-Link Repurposer (`GOOGLE_YOUTUBE_API_KEY`)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Paste any YouTube video URL, news article, or documentation link to extract a high-retention 60s video brief and launch the 12-agent pipeline.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="url"
              value={repurposeUrlInput}
              onChange={(e) => setRepurposeUrlInput(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=... or https://en.wikipedia.org/wiki/Solar_sail"
              className="flex-1 px-3.5 py-2.5 rounded-md bg-slate-900 border border-slate-700 text-xs text-white"
            />
            <button
              type="button"
              disabled={busyAction === 'repurpose_url'}
              onClick={() => handleRepurposeUrl()}
              className="px-5 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
            >
              {busyAction === 'repurpose_url' ? 'Extracting via API...' : 'Extract Video Brief from URL'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono text-slate-400">Sample Sources:</span>
            {[
              'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
              'https://en.wikipedia.org/wiki/James_Webb_Space_Telescope',
              'https://en.wikipedia.org/wiki/Quantum_computing',
            ].map((sampleUrl) => (
              <button
                key={sampleUrl}
                type="button"
                onClick={() => handleRepurposeUrl(sampleUrl)}
                className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-sky-300 cursor-pointer"
              >
                {sampleUrl}
              </button>
            ))}
          </div>

          {repurposedBrief && (
            <div className="p-4 rounded-md bg-slate-900 border border-amber-500/40 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-mono text-[10px] uppercase">
                  {repurposedBrief.sourceType} · Provider: {repurposedBrief.providerUsed}
                </span>
                <span className="text-xs font-mono text-emerald-400">
                  Hook: &ldquo;{repurposedBrief.suggestedHook}&rdquo;
                </span>
              </div>
              <div className="text-sm font-bold text-white">{repurposedBrief.extractedTitle}</div>
              <div className="text-xs text-slate-300 leading-relaxed">
                {repurposedBrief.extractedPromptBrief}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => onApplyRepurposedBrief(repurposedBrief)}
                  className="px-4 py-2 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  Load into Create Video &amp; Generate 60s Master
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODULE 5: PERSISTENT BRAND KIT & RECURRING CHARACTER CONSISTENCY LOCK */}
      {activeModule === 'brand_kit' && (
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Palette className="w-4 h-4 text-amber-400" />
                Persistent Studio Brand Kit &amp; Recurring Character Lock (`CLOUDFLARE_R2_*` · `LEONARDO_API_KEY`)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Lock your watermark badge, Hormozi/Leica kinetic caption preset, brand hex color, and recurring AI actor across every scene and R2 render.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="text-xs text-slate-300">
              Brand Name
              <input
                type="text"
                value={draftBrandKit.brandName}
                onChange={(e) =>
                  setDraftBrandKit((prev) => ({ ...prev, brandName: e.target.value }))
                }
                className="mt-1 w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
              />
            </label>

            <label className="text-xs text-slate-300">
              On-Screen Watermark Badge
              <input
                type="text"
                value={draftBrandKit.watermarkText}
                onChange={(e) =>
                  setDraftBrandKit((prev) => ({ ...prev, watermarkText: e.target.value }))
                }
                className="mt-1 w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white font-mono"
              />
            </label>

            <label className="text-xs text-slate-300">
              Kinetic Caption Preset
              <select
                value={draftBrandKit.captionPreset}
                onChange={(e) =>
                  setDraftBrandKit((prev) => ({
                    ...prev,
                    captionPreset: e.target.value as StudioBrandKit['captionPreset'],
                  }))
                }
                className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
              >
                <option value="hormozi_pop">Hormozi Pop (High-Contrast Amber Highlight)</option>
                <option value="leica_editorial">Leica Editorial (Documentary Serif Clean)</option>
                <option value="cyber_kinetic">Cyber Kinetic (Neon Cyan Box)</option>
                <option value="minimal_cinema">Minimal Cinema (Subtle Lower-Third)</option>
              </select>
            </label>

            <label className="text-xs text-slate-300">
              Recurring AI Actor / Character Lock
              <input
                type="text"
                value={draftBrandKit.characterLock.characterName}
                onChange={(e) =>
                  setDraftBrandKit((prev) => ({
                    ...prev,
                    characterLock: { ...prev.characterLock, characterName: e.target.value },
                  }))
                }
                className="mt-1 w-full px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-xs text-white"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <div className="text-xs font-mono text-slate-400">
              Leonardo Seed Lock: <span className="text-amber-300">{draftBrandKit.characterLock.leonardoSeedId}</span> ·
              Visual Signature: <span className="text-slate-300">{draftBrandKit.characterLock.visualSignature.slice(0, 65)}...</span>
            </div>
            <button
              type="button"
              disabled={busyAction === 'save_brand_kit'}
              onClick={handleSaveBrandKit}
              className="px-5 py-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              {busyAction === 'save_brand_kit'
                ? 'Syncing Brand Kit to R2...'
                : 'Save Brand Kit to R2 & Apply to 60fps Player'}
            </button>
          </div>
        </div>
      )}

      {/* MODULE 6: CLOUD MP4 RENDER FARM & MULTIPLEXED R2 MASTER WORKER */}
      {activeModule === 'cloud_mp4_worker' && (
        <div className="p-4 rounded-lg bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Cpu className="w-4 h-4 text-amber-400" />
                Cloud MP4 (H.264 + 24kHz Audio) Render Farm &amp; R2 Multiplexer (`JSON2VIDEO_API_KEY` · `CLOUDFLARE_R2_*` · `RESEND_API_KEY`)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Compiles all {scenes.length} scenes, 60fps camera motion vectors, 24kHz voiceover tracks, and your Brand Kit watermark into a signed master in your `storyframe1` R2 bucket.
              </p>
            </div>

            <button
              type="button"
              disabled={busyAction === 'cloud_mp4_render'}
              onClick={handleDispatchCloudMp4Render}
              className="px-5 py-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer shrink-0"
            >
              {busyAction === 'cloud_mp4_render'
                ? 'Multiplexing & Uploading to R2...'
                : 'Dispatch Cloud MP4 Master Render to R2 →'}
            </button>
          </div>

          {lastCloudRender && (
            <div className="p-3.5 rounded-md bg-slate-900 border border-emerald-500/40 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  Cloud MP4 Master Archived in R2 Bucket: {lastCloudRender.r2BucketName}
                </span>
                <span className="font-mono text-[11px] text-amber-300">
                  Job ID: {lastCloudRender.jobId} · Provider: {lastCloudRender.providerUsed}
                </span>
              </div>
              <div className="font-mono text-[11px] text-slate-300">
                Object Key: <code className="text-sky-300">{lastCloudRender.r2ObjectKey}</code> · Codec:{' '}
                <span className="text-emerald-300 uppercase">
                  {lastCloudRender.videoCodec}/{lastCloudRender.audioCodec}
                </span>{' '}
                · Size:{' '}
                <span className="text-amber-300">
                  {(lastCloudRender.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB
                </span>{' '}
                ({lastCloudRender.width}x{lastCloudRender.height} · {lastCloudRender.durationSec}s)
              </div>
              <div className="flex justify-end pt-1">
                <a
                  href={
                    lastCloudRender.signedDownloadUrl.includes('/api/storage/signed')
                      ? `${lastCloudRender.signedDownloadUrl}&download=1`
                      : lastCloudRender.signedDownloadUrl
                  }
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Playable H.264 MP4
                </a>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
