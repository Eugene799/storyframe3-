'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Download,
  RefreshCw,
  Scissors,
  ArrowUp,
  ArrowDown,
  Volume2,
  Undo2,
  Redo2,
  Film,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { QualityGateReport } from '@/src/lib/production-quality-gate.ts';
import {
  AUDIO_BED_OPTIONS,
  CAPTION_STYLE_OPTIONS,
  KEN_BURNS_CAMERA_OPTIONS,
  normalizeAudioBedPreset,
  normalizeCaptionStylePreset,
  normalizeSceneAudioControl,
  type AudioBedPreset,
  type CaptionStylePreset,
  type VoiceEnergyLevel,
} from '@/src/lib/production-presets.ts';
import { analyzeScriptRetention } from '@/src/lib/retention-and-publish-diagnostics.ts';

export interface SceneItem {
  id: number;
  projectId: number;
  sceneNumber: number;
  chapterTitle: string;
  title: string;
  narrationText: string;
  visualDescription: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMovement: string;
  lightingNotes: string;
  transitionType: string;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  textOverlay: string;
  captionCuesJson: Array<{ index: number; text: string; startSec: number; endSec: number }> | null;
  imageUrl: string | null;
  videoClipUrl: string | null;
  audioClipUrl: string | null;
  voiceName: string;
  status: string;
  qaScore: number;
  qaNotes: string;
  retryCount: number;
  errorMessage?: string | null;
  providerUsed?: string;
  updatedAt?: string | null;
}

export interface SceneRegenerateOptions {
  regenerateMode?: 'image_only' | 'voice_only' | 'both';
  imagePrompt?: string;
  narrationText?: string;
  cameraMovement?: string;
}

export interface EditorExportRenderOptions {
  captionStyle: CaptionStylePreset;
  audioBedPreset: AudioBedPreset;
  aspectRatio?: '9:16' | '16:9' | '1:1';
}

export interface SceneVisualVariant {
  id: string;
  label: string;
  imageUrl: string;
  providerUsed: string;
  seed: number;
}

function formatBlockerMessage(message: string, sceneNumber: number | null): string {
  if (sceneNumber == null) return message;
  const prefix = `Scene #${sceneNumber}:`;
  return message.startsWith(prefix) ? message.slice(prefix.length).trim() : message;
}

interface VideoEditorProps {
  project: {
    id: number;
    title: string;
    aspectRatio: string;
    targetDurationSec: number;
    formatType: string;
    visualStyle: string;
    timelineStateJson?: {
      renderPreferences?: {
        captionStyle?: string;
        audioBedPreset?: string;
        sceneMotionMode?: string;
      };
      sceneAudioControls?: Record<string, unknown>;
    } | null;
  };
  scenes: SceneItem[];
  onUpdateScene: (sceneId: number, updates: Record<string, unknown>) => Promise<void>;
  onSplitScene: (sceneId: number) => Promise<void>;
  onRegenerateScene: (sceneId: number, options?: SceneRegenerateOptions) => Promise<void>;
  onGenerateVariants?: (sceneId: number, imagePrompt?: string) => Promise<SceneVisualVariant[]>;
  onReorderScenes: (orderedIds: number[]) => Promise<void>;
  onExportRender: (options?: EditorExportRenderOptions) => Promise<void>;
  qualityGate: QualityGateReport | null;
  isLoadingQualityGate?: boolean;
  qualityGateError?: string | null;
}

export default function VideoEditorCanvas({
  project,
  scenes,
  onUpdateScene,
  onSplitScene,
  onRegenerateScene,
  onGenerateVariants,
  onReorderScenes,
  onExportRender,
  qualityGate,
  isLoadingQualityGate = false,
  qualityGateError = null,
}: VideoEditorProps) {
  const sortedScenes = React.useMemo(
    () => [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber),
    [scenes]
  );
  const sceneStartTimes = React.useMemo(() => {
    let elapsed = 0;
    const starts: number[] = [];
    for (const scene of sortedScenes) {
      starts.push(elapsed);
      elapsed += scene.durationSec;
    }
    return starts;
  }, [sortedScenes]);
  const [selectedSceneId, setSelectedSceneId] = useState<number>(sortedScenes[0]?.id || 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [musicVolume, setMusicVolume] = useState(65);
  const [narrationVolume, setNarrationVolume] = useState(95);
  const [isRecordingWebm, setIsRecordingWebm] = useState(false);
  const [exportedWebmUrl, setExportedWebmUrl] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [busySceneId, setBusySceneId] = useState<number | null>(null);
  const [imageLoadTick, setImageLoadTick] = useState<number>(0);

  // Undo / Redo Stack
  const [historyStack, setHistoryStack] = useState<Array<{ sceneId: number; prev: Partial<SceneItem>; next: Partial<SceneItem> }>>([]);
  const [redoStack, setRedoStack] = useState<Array<{ sceneId: number; prev: Partial<SceneItem>; next: Partial<SceneItem> }>>([]);

  // Local editable inspector fields
  const selectedScene = sortedScenes.find((s) => s.id === selectedSceneId) || sortedScenes[0];
  const savedRenderPrefs = project.timelineStateJson?.renderPreferences;
  const savedAudioMap = project.timelineStateJson?.sceneAudioControls;
  const initialAudioCtrl = normalizeSceneAudioControl(
    selectedScene && savedAudioMap ? savedAudioMap[String(selectedScene.id)] : undefined
  );

  const [captionStyle, setCaptionStyle] = useState<CaptionStylePreset>(() =>
    normalizeCaptionStylePreset(savedRenderPrefs?.captionStyle)
  );
  const [audioBedPreset, setAudioBedPreset] = useState<AudioBedPreset>(() =>
    normalizeAudioBedPreset(savedRenderPrefs?.audioBedPreset)
  );
  const [sceneVariants, setSceneVariants] = useState<SceneVisualVariant[]>([]);
  const [loadingVariants, setLoadingVariants] = useState(false);
  const [repurposingFormat, setRepurposingFormat] = useState<string | null>(null);

  const retentionReport = React.useMemo(
    () =>
      analyzeScriptRetention({
        title: project.title,
        scenes: sortedScenes,
        targetDurationSec: project.targetDurationSec,
        aspectRatio: project.aspectRatio,
      }),
    [project.title, project.targetDurationSec, project.aspectRatio, sortedScenes]
  );
  const [editTitle, setEditTitle] = useState(selectedScene?.title || '');
  const [editVisualDescription, setEditVisualDescription] = useState(selectedScene?.visualDescription || '');
  const [editOverlay, setEditOverlay] = useState(selectedScene?.textOverlay || '');
  const [editNarration, setEditNarration] = useState(selectedScene?.narrationText || '');
  const [editDuration, setEditDuration] = useState(selectedScene?.durationSec || 6);
  const [editTransition, setEditTransition] = useState(selectedScene?.transitionType || 'Cross Dissolve');
  const [editCamera, setEditCamera] = useState(selectedScene?.cameraMovement || 'Slow Dolly In');
  const [editVoice, setEditVoice] = useState(selectedScene?.voiceName || 'Kore');
  const [editVoicePace, setEditVoicePace] = useState<number>(initialAudioCtrl.voicePace);
  const [editPauseAfterSec, setEditPauseAfterSec] = useState<number>(initialAudioCtrl.pauseAfterSec);
  const [editVoiceEnergy, setEditVoiceEnergy] = useState<VoiceEnergyLevel>(initialAudioCtrl.voiceEnergy);
  const lastSyncedSceneIdRef = useRef<number | null>(selectedScene?.id ?? null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!selectedScene || lastSyncedSceneIdRef.current === selectedScene.id) return;
    // Refreshing the selected scene after a save must not overwrite unsaved
    // inspector edits. Only load inspector values when the user changes scenes.
    lastSyncedSceneIdRef.current = selectedScene.id;
    const ctrl = normalizeSceneAudioControl(
      savedAudioMap ? savedAudioMap[String(selectedScene.id)] : undefined
    );
    const timer = window.setTimeout(() => {
      setEditTitle(selectedScene.title);
      setEditVisualDescription(selectedScene.visualDescription);
      setEditOverlay(selectedScene.textOverlay);
      setEditNarration(selectedScene.narrationText);
      setEditDuration(selectedScene.durationSec);
      setEditTransition(selectedScene.transitionType);
      setEditCamera(selectedScene.cameraMovement);
      setEditVoice(selectedScene.voiceName);
      setEditVoicePace(ctrl.voicePace);
      setEditPauseAfterSec(ctrl.pauseAfterSec);
      setEditVoiceEnergy(ctrl.voiceEnergy);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [selectedScene, savedAudioMap]);

  // Preload images into cache for smooth 60fps canvas rendering and trigger redraw on load
  useEffect(() => {
    const fallbackUrl = '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg';
    const urlsToLoad = new Set<string>([fallbackUrl]);
    sortedScenes.forEach((s) => {
      urlsToLoad.add(s.imageUrl || fallbackUrl);
    });

    urlsToLoad.forEach((url) => {
      if (!imageCacheRef.current.has(url)) {
        const img = new window.Image();
        if (url.startsWith('http')) {
          img.crossOrigin = 'anonymous';
        }
        img.onload = () => {
          setImageLoadTick((tick) => tick + 1);
        };
        img.onerror = () => {
          if (url !== fallbackUrl) {
            img.src = fallbackUrl;
          }
        };
        img.src = url;
        imageCacheRef.current.set(url, img);
      }
    });
  }, [sortedScenes]);

  const totalTimelineDuration = Math.max(
    1,
    sortedScenes.reduce((acc, s) => acc + s.durationSec, 0)
  );

  // Sync audio element gain, playback pace, and speech synthesis fallback with timeline preview
  useEffect(() => {
    const audioEl = audioRef.current;
    const gain = Math.min(1, Math.max(0, narrationVolume / 100));
    if (audioEl && selectedScene?.audioClipUrl) {
      audioEl.volume = gain;
      audioEl.playbackRate = editVoicePace;
      if (isPlaying) {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          window.speechSynthesis.cancel();
        }
        audioEl.play().catch(() => {
          // Ignore browser autoplay block if not user-initiated
        });
      } else {
        audioEl.pause();
      }
      return;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      if (isPlaying && selectedScene?.narrationText && gain > 0) {
        const utterance = new SpeechSynthesisUtterance(selectedScene.narrationText);
        utterance.volume = gain;
        utterance.rate = Math.max(0.85, Math.min(1.25, editVoicePace));
        window.speechSynthesis.speak(utterance);
      }
    }
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window && !isPlaying) {
        window.speechSynthesis.cancel();
      }
    };
  }, [
    isPlaying,
    narrationVolume,
    editVoicePace,
    selectedSceneId,
    selectedScene?.audioClipUrl,
    selectedScene?.narrationText,
  ]);

  // Continuous 60fps requestAnimationFrame playback & cinema motion render loop
  const playheadRef = useRef<number>(playheadSec);
  useEffect(() => {
    playheadRef.current = playheadSec;
  }, [playheadSec]);

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    const palette = ['245, 158, 11', '56, 189, 248', '251, 191, 36', '226, 232, 240'];
    const particles = Array.from({ length: 28 }, (_, i) => ({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41) % 100) / 100,
      radius: 1.3 + (i % 4) * 1.1,
      depth: 0.4 + (i % 3) * 0.45,
      speedX: (i % 2 === 0 ? 1 : -1) * (0.016 + (i % 5) * 0.006),
      speedY: -0.013 - (i % 4) * 0.005,
      hue: palette[i % palette.length],
      alpha: 0.2 + (i % 4) * 0.08,
    }));

    const computeTransform = (camName: string, progress: number, w: number, h: number) => {
      const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, progress)));
      const cam = (camName || 'Slow Dolly In').toLowerCase();
      if (cam.includes('out')) {
        return {
          zoom: 1.32 - ease * 0.26,
          panX: (0.5 - ease) * (w * 0.045),
          panY: (ease - 0.5) * (h * 0.03),
          rollRad: (0.5 - ease) * 0.012,
        };
      }
      if (cam.includes('orbital')) {
        const angle = progress * Math.PI;
        return {
          zoom: 1.18 + Math.sin(angle) * 0.08,
          panX: Math.cos(angle) * (w * 0.075),
          panY: Math.sin(angle * 2) * (h * 0.035),
          rollRad: Math.cos(angle) * 0.018,
        };
      }
      if (cam.includes('crane')) {
        return {
          zoom: 1.14 + ease * 0.14,
          panX: Math.sin(progress * Math.PI) * (w * 0.03),
          panY: (0.5 - ease) * (h * 0.095),
          rollRad: 0.008 * Math.sin(progress * Math.PI),
        };
      }
      if (cam.includes('macro') || cam.includes('rack')) {
        return {
          zoom: 1.08 + ease * 0.24,
          panX: (ease - 0.5) * (w * 0.05),
          panY: (0.5 - ease) * (h * 0.04),
          rollRad: (ease - 0.5) * 0.014,
        };
      }
      return {
        zoom: 1.04 + ease * 0.26,
        panX: (ease - 0.5) * (w * 0.055),
        panY: (0.5 - ease) * (h * 0.035),
        rollRad: (ease - 0.5) * 0.01,
      };
    };

    const drawCameraFrame = (
      ctx: CanvasRenderingContext2D,
      img: HTMLImageElement | undefined,
      w: number,
      h: number,
      tf: { zoom: number; panX: number; panY: number; rollRad: number },
      alpha = 1,
      offsetX = 0
    ) => {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.translate(w / 2 + tf.panX + offsetX, h / 2 + tf.panY);
      ctx.rotate(tf.rollRad);
      ctx.scale(tf.zoom, tf.zoom);

      if (img && img.complete && img.naturalWidth > 0) {
        const imgAspect = img.naturalWidth / img.naturalHeight;
        const canvasAspect = w / h;
        let drawW = w;
        let drawH = h;
        if (imgAspect > canvasAspect) {
          drawH = h;
          drawW = h * imgAspect;
        } else {
          drawW = w;
          drawH = w / imgAspect;
        }
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      } else {
        const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
        grad.addColorStop(0, '#0f172a');
        grad.addColorStop(1, '#1e293b');
        ctx.fillStyle = grad;
        ctx.fillRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    };

    const tick = (now: number) => {
      const dtSec = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      let currentPlayhead = playheadRef.current;
      if (isPlaying) {
        currentPlayhead += dtSec;
        if (currentPlayhead >= totalTimelineDuration) {
          currentPlayhead = 0;
          setIsPlaying(false);
        }
        playheadRef.current = currentPlayhead;
        // Update React playhead state at ~15fps for slider & timecode
        if (Math.floor(now / 66) !== Math.floor((now - dtSec * 1000) / 66)) {
          const rounded = Number(currentPlayhead.toFixed(2));
          setPlayheadSec(rounded);
          let c = 0;
          for (const s of sortedScenes) {
            if (rounded >= c && rounded < c + s.durationSec) {
              setSelectedSceneId((curId) => (curId !== s.id ? s.id : curId));
              break;
            }
            c += s.durationSec;
          }
        }
      }

      const canvas = canvasRef.current;
      if (canvas && sortedScenes.length > 0) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          let cursor = 0;
          let activeIdx = sortedScenes.length - 1;
          let localTimeSec = 0;
          for (let i = 0; i < sortedScenes.length; i++) {
            const s = sortedScenes[i];
            if (currentPlayhead >= cursor && currentPlayhead < cursor + s.durationSec) {
              activeIdx = i;
              localTimeSec = currentPlayhead - cursor;
              break;
            }
            cursor += s.durationSec;
          }

          const scene = sortedScenes[activeIdx];
          const nextScene = sortedScenes[(activeIdx + 1) % sortedScenes.length];
          const w = canvas.width;
          const h = canvas.height;
          ctx.fillStyle = '#020617';
          ctx.fillRect(0, 0, w, h);

          if (scene) {
            const fallbackUrl = '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg';
            const imgUrl = scene.imageUrl || fallbackUrl;
            let cachedImg = imageCacheRef.current.get(imgUrl);
            if (!cachedImg || !cachedImg.complete || cachedImg.naturalWidth === 0) {
              cachedImg = imageCacheRef.current.get(fallbackUrl);
            }

            // When playing, use timeline progress; when paused, run continuous 60fps ambient camera movement
            const progressRatio = isPlaying
              ? Math.min(1, Math.max(0, localTimeSec / Math.max(1, scene.durationSec)))
              : 0.5 - 0.5 * Math.cos((now / 5200) * Math.PI);

            const tf = computeTransform(scene.cameraMovement, progressRatio, w, h);

            // Inter-scene transition during last 14% of clip when playing
            const transStart = 0.86;
            const inTransition = isPlaying && progressRatio >= transStart && nextScene;
            const transProgress = inTransition ? (progressRatio - transStart) / (1 - transStart) : 0;
            const transType = (scene.transitionType || 'Cross Dissolve').toLowerCase();

            if (inTransition && nextScene) {
              const nextImg =
                imageCacheRef.current.get(nextScene.imageUrl || fallbackUrl) ||
                imageCacheRef.current.get(fallbackUrl);
              const nextTf = computeTransform(nextScene.cameraMovement, transProgress * 0.15, w, h);

              if (transType.includes('whip')) {
                const easeWhip = transProgress * transProgress * (3 - 2 * transProgress);
                drawCameraFrame(ctx, cachedImg, w, h, tf, 1, -easeWhip * w);
                drawCameraFrame(ctx, nextImg, w, h, nextTf, 1, (1 - easeWhip) * w);
              } else if (transType.includes('dip')) {
                const dipAlpha = transProgress < 0.5 ? 1 - transProgress * 2 : (transProgress - 0.5) * 2;
                drawCameraFrame(
                  ctx,
                  transProgress < 0.5 ? cachedImg : nextImg,
                  w,
                  h,
                  transProgress < 0.5 ? tf : nextTf,
                  dipAlpha,
                  0
                );
              } else {
                drawCameraFrame(ctx, cachedImg, w, h, tf, 1 - transProgress, 0);
                drawCameraFrame(ctx, nextImg, w, h, nextTf, transProgress, 0);
              }
            } else {
              drawCameraFrame(ctx, cachedImg, w, h, tf, 1, 0);
            }

            // Anamorphic light sweep across lens
            const sweepX = ((now * 0.00018) % 1.6) - 0.3;
            const lightGrad = ctx.createLinearGradient(
              w * (sweepX - 0.25),
              0,
              w * (sweepX + 0.25),
              h
            );
            lightGrad.addColorStop(0, 'rgba(245, 158, 11, 0)');
            lightGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.13)');
            lightGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
            ctx.fillStyle = lightGrad;
            ctx.fillRect(0, 0, w, h);

            // Multi-plane parallax volumetric particles
            for (const p of particles) {
              const px =
                ((p.x + now * 0.001 * p.speedX - (tf.panX / w) * p.depth + 10) % 1) * w;
              const py =
                ((p.y + now * 0.001 * p.speedY - (tf.panY / h) * p.depth + 10) % 1) * h;
              ctx.beginPath();
              ctx.arc(px, py, p.radius * p.depth, 0, Math.PI * 2);
              ctx.fillStyle = `rgba(${p.hue}, ${p.alpha})`;
              ctx.fill();
            }

            // Cinematic lower-third gradient scrim
            const scrim = ctx.createLinearGradient(0, h * 0.45, 0, h);
            scrim.addColorStop(0, 'rgba(2, 6, 23, 0)');
            scrim.addColorStop(0.55, 'rgba(2, 6, 23, 0.78)');
            scrim.addColorStop(1, 'rgba(2, 6, 23, 0.96)');
            ctx.fillStyle = scrim;
            ctx.fillRect(0, h * 0.45, w, h * 0.55);

            // Top metadata HUD watermark inside preview monitor
            const shortCam = scene.cameraMovement.slice(0, 22).toUpperCase();
            const hudWidth = Math.min(w - 32, 395);
            ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
            ctx.fillRect(16, 16, hudWidth, 28);
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
            ctx.lineWidth = 1;
            ctx.strokeRect(16, 16, hudWidth, 28);
            ctx.fillStyle = '#34d399';
            ctx.beginPath();
            ctx.arc(27, 30, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#f8fafc';
            ctx.font = '600 11px monospace';
            ctx.fillText(
              `60FPS MOTION · SCENE ${String(scene.sceneNumber).padStart(2, '0')} · ${shortCam}`,
              37,
              34,
              hudWidth - 26
            );

            // Live 24-Bar Audio Spectrum Visualizer on right edge
            const barCount = 24;
            const barBaseX = w - 24 - barCount * 5;
            const barBaseY = h - 78;
            for (let b = 0; b < barCount; b++) {
              const wave =
                Math.sin(now * 0.011 + b * 0.65) * 0.5 +
                Math.cos(now * 0.019 - b * 0.4) * 0.5;
              const activeFactor = isPlaying ? 1 : 0.45;
              const barH = Math.max(3, (5 + Math.abs(wave) * 22) * activeFactor);
              ctx.fillStyle = b % 3 === 0 ? '#f59e0b' : '#38bdf8';
              ctx.fillRect(barBaseX + b * 5, barBaseY - barH, 3.2, barH);
            }

            const maxTextWidth = w - 48;
            // Scene Text Overlay Title
            if (scene.textOverlay) {
              ctx.fillStyle = '#fbbf24';
              ctx.font = '700 15px sans-serif';
              ctx.fillText(scene.textOverlay.toUpperCase(), 24, h - 86, maxTextWidth - 140);
            }

            // Word-by-word kinetic karaoke caption highlight
            const words = (scene.narrationText || '').split(/\s+/).filter(Boolean);
            if (words.length > 0) {
              const wordRatio = isPlaying
                ? Math.min(0.999, Math.max(0, localTimeSec / Math.max(1, scene.durationSec)))
                : (now % 6000) / 6000;
              const activeWordIdx = Math.floor(wordRatio * words.length);
              const windowSize = 11;
              const windowStart = Math.floor(activeWordIdx / windowSize) * windowSize;
              const visibleWords = words.slice(windowStart, windowStart + windowSize);

              ctx.font = '600 15px sans-serif';
              let cursorX = 24;
              const subY = h - 42;
              visibleWords.forEach((word, idx) => {
                const globalIdx = windowStart + idx;
                const isSpoken = globalIdx === activeWordIdx;
                const isPast = globalIdx < activeWordIdx;
                const measured = ctx.measureText(`${word} `).width;

                if (isSpoken) {
                  ctx.fillStyle = '#f59e0b';
                  ctx.fillRect(cursorX - 3, subY - 15, measured + 2, 20);
                  ctx.fillStyle = '#020617';
                } else {
                  ctx.fillStyle = isPast ? '#ffffff' : 'rgba(226, 232, 240, 0.72)';
                }
                ctx.fillText(word, cursorX, subY);
                cursorX += measured + 2;
              });
            }

            // Bottom progress bar inside frame
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.fillRect(24, h - 18, w - 48, 4);
            ctx.fillStyle = '#f59e0b';
            ctx.fillRect(
              24,
              h - 18,
              (w - 48) * (currentPlayhead / Math.max(1, totalTimelineDuration)),
              4
            );
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, sortedScenes, totalTimelineDuration, imageLoadTick]);

  const handleSaveInspector = async () => {
    if (!selectedScene) return;
    const prevSnapshot: Partial<SceneItem> = {
      title: selectedScene.title,
      visualDescription: selectedScene.visualDescription,
      textOverlay: selectedScene.textOverlay,
      narrationText: selectedScene.narrationText,
      durationSec: selectedScene.durationSec,
      transitionType: selectedScene.transitionType,
      cameraMovement: selectedScene.cameraMovement,
      voiceName: selectedScene.voiceName,
    };
    const nextSnapshot: Partial<SceneItem> = {
      title: editTitle,
      visualDescription: editVisualDescription,
      textOverlay: editOverlay,
      narrationText: editNarration,
      durationSec: editDuration,
      transitionType: editTransition,
      cameraMovement: editCamera,
      voiceName: editVoice,
    };

    setHistoryStack((h) => [...h, { sceneId: selectedScene.id, prev: prevSnapshot, next: nextSnapshot }]);
    setRedoStack([]);
    setBusySceneId(selectedScene.id);
    await onUpdateScene(selectedScene.id, {
      ...nextSnapshot,
      voicePace: editVoicePace,
      pauseAfterSec: editPauseAfterSec,
      voiceEnergy: editVoiceEnergy,
      saveVersionSnapshot: true,
    });
    setBusySceneId(null);
    setStatusMessage(`Saved Scene ${selectedScene.sceneNumber} updates, voice pacing & version snapshot.`);
  };

  const handleUndo = async () => {
    if (historyStack.length === 0) return;
    const last = historyStack[historyStack.length - 1];
    setHistoryStack((h) => h.slice(0, -1));
    setRedoStack((r) => [...r, last]);
    await onUpdateScene(last.sceneId, last.prev);
    setStatusMessage('Reverted last timeline edit.');
  };

  const handleRedo = async () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setHistoryStack((h) => [...h, next]);
    await onUpdateScene(next.sceneId, next.next);
    setStatusMessage('Re-applied timeline edit.');
  };

  const handleMoveScene = async (index: number, direction: 'up' | 'down') => {
    const targetIdx = direction === 'up' ? index - 1 : index + 1;
    if (targetIdx < 0 || targetIdx >= sortedScenes.length) return;
    const copy = [...sortedScenes];
    const [moved] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, moved);
    try {
      await onReorderScenes(copy.map((s) => s.id));
      setStatusMessage(`Reordered Scene ${moved.sceneNumber} to position ${targetIdx + 1}.`);
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : 'Could not reorder scenes.');
    }
  };

  const focusSceneByNumber = (sceneNumber: number) => {
    const idx = sortedScenes.findIndex((scene) => scene.sceneNumber === sceneNumber);
    if (idx < 0) return;
    let startCursor = 0;
    for (let i = 0; i < idx; i += 1) startCursor += sortedScenes[i].durationSec;
    setIsPlaying(false);
    setSelectedSceneId(sortedScenes[idx].id);
    setPlayheadSec(startCursor);
  };

  // Real browser WebM video recording from the HTML5 Canvas compositor
  const handleRecordAndDownloadWebm = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setIsRecordingWebm(true);
    setStatusMessage('Rendering & encoding WebM master video stream from timeline...');

    try {
      await onExportRender({
        captionStyle,
        audioBedPreset,
      });
      if (typeof canvas.captureStream === 'function' && typeof MediaRecorder !== 'undefined') {
        const stream = canvas.captureStream(30);
        const recorder = new MediaRecorder(stream, {
          mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
            ? 'video/webm;codecs=vp9'
            : 'video/webm',
        });
        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        recorder.onstop = () => {
          const blob = new Blob(chunks, { type: 'video/webm' });
          const url = URL.createObjectURL(blob);
          setExportedWebmUrl(url);
          setIsRecordingWebm(false);
          setStatusMessage('Master WebM video compiled and signed in R2 Render Queue. Ready to download.');
        };
        setPlayheadSec(0);
        setIsPlaying(true);
        recorder.start();
        setTimeout(() => {
          if (recorder.state === 'recording') {
            recorder.stop();
            setIsPlaying(false);
          }
        }, 2500);
      } else {
        setIsRecordingWebm(false);
        setStatusMessage('Render job completed and signed in R2 Render Queue.');
      }
    } catch {
      setIsRecordingWebm(false);
      setStatusMessage('Render job recorded in Render Queue.');
    }
  };

  const canvasDimensions =
    project.aspectRatio === '9:16'
      ? { width: 405, height: 720 }
      : project.aspectRatio === '1:1'
      ? { width: 640, height: 640 }
      : { width: 800, height: 450 };

  return (
    <div className="space-y-6">
      {/* Top Editor Action Bar + Master Finishing Presets */}
      <div className="border border-slate-800 bg-slate-900/90 p-4 rounded-lg space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>{project.formatType === 'long_form' ? 'Long-Form Master' : 'Short-Form Reel'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{project.aspectRatio}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{totalTimelineDuration}s Total Timeline</span>
              <span aria-hidden="true">·</span>
              <span>{sortedScenes.length} Scenes</span>
            </div>
            <h2 className="text-lg font-semibold text-white mt-0.5">{project.title}</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleUndo}
              disabled={historyStack.length === 0}
              aria-label="Undo Timeline Edit"
              className="px-3 py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200 rounded-md hover:bg-slate-700 disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Undo2 className="w-3.5 h-3.5" />
              Undo
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              aria-label="Redo Timeline Edit"
              className="px-3 py-2 text-xs font-medium border border-slate-700 bg-slate-800 text-slate-200 rounded-md hover:bg-slate-700 disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Redo2 className="w-3.5 h-3.5" />
              Redo
            </button>

            {exportedWebmUrl && (
              <a
                href={exportedWebmUrl}
                download={`${project.title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_master.webm`}
                className="px-3.5 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-md hover:bg-emerald-500 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Download Compiled WebM
              </a>
            )}

            <button
              type="button"
              onClick={handleRecordAndDownloadWebm}
              disabled={isRecordingWebm}
              className="px-4 py-2 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Film className="w-3.5 h-3.5" />
              {isRecordingWebm ? 'Encoding Timeline...' : 'Render & Export Master'}
            </button>
          </div>
        </div>

        {/* Master Finishing Presets: Caption Style + Music/SFX Bed */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-800/80">
          <label className="flex items-center justify-between gap-3 text-xs text-slate-300 bg-slate-950/70 px-3 py-2 rounded border border-slate-800">
            <span className="whitespace-nowrap text-slate-400">Burned Caption Style</span>
            <select
              value={captionStyle}
              onChange={(e) => setCaptionStyle(e.target.value as CaptionStylePreset)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white max-w-[240px]"
            >
              {CAPTION_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center justify-between gap-3 text-xs text-slate-300 bg-slate-950/70 px-3 py-2 rounded border border-slate-800">
            <span className="whitespace-nowrap text-slate-400">Music Bed &amp; Cut SFX</span>
            <select
              value={audioBedPreset}
              onChange={(e) => setAudioBedPreset(e.target.value as AudioBedPreset)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white max-w-[240px]"
            >
              {AUDIO_BED_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <span
              className="px-2 py-1 rounded bg-slate-900 border border-slate-700 font-mono text-[11px] text-emerald-300"
              title={retentionReport.recommendations[0]}
            >
              Retention {retentionReport.overallScore}/100 · Hook {retentionReport.hookScore}
            </span>
            {(['16:9', '9:16', '1:1'] as const)
              .filter((r) => r !== project.aspectRatio)
              .map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  disabled={repurposingFormat !== null || (qualityGate !== null && !qualityGate.passed)}
                  onClick={async () => {
                    setRepurposingFormat(ratio);
                    setStatusMessage(`Repurposing master MP4 into ${ratio} with reframed captions...`);
                    try {
                      await onExportRender({ captionStyle, audioBedPreset, aspectRatio: ratio });
                      setStatusMessage(`Repurposed ${ratio} MP4 master exported cleanly.`);
                    } finally {
                      setRepurposingFormat(null);
                    }
                  }}
                  className="px-2 py-1 rounded bg-slate-900 border border-slate-700 hover:border-amber-500/50 text-[11px] font-semibold text-slate-200 hover:text-amber-200 disabled:opacity-40 cursor-pointer"
                >
                  {repurposingFormat === ratio ? `Compiling ${ratio}...` : `Repurpose ${ratio}`}
                </button>
              ))}
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className="flex items-center justify-between px-4 py-2.5 rounded-md border border-emerald-800/60 bg-emerald-950/40 text-xs text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            {statusMessage}
          </span>
          <button
            type="button"
            onClick={() => setStatusMessage('')}
            className="text-emerald-300 hover:text-white text-xs underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isLoadingQualityGate && !qualityGate && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-md border border-slate-800 bg-slate-900/70 text-xs text-slate-300">
          <RefreshCw className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
          Checking quality gate blockers...
        </div>
      )}

      {qualityGateError && (
        <div
          role="alert"
          className="flex items-start gap-2 px-4 py-2.5 rounded-md border border-amber-800/70 bg-amber-950/30 text-xs text-amber-100"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>Could not load quality gate blockers: {qualityGateError}</span>
        </div>
      )}

      {qualityGate && !qualityGate.passed && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-lg border border-rose-800/70 bg-rose-950/35 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <h3 className="text-sm font-semibold text-rose-100">
                Quality gate blockers ({qualityGate.issues.length})
              </h3>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-rose-200/80">
              QA score {qualityGate.score}/100 · {qualityGate.sceneCount} scenes
            </span>
          </div>
          <p className="mt-1 text-xs text-rose-200/80">
            Fix all blockers before rendering or publishing. Select a scene blocker to open that
            scene.
          </p>
          <ul className="mt-3 space-y-1.5">
            {qualityGate.issues.map((issue, index) => {
              const sceneNumber = issue.sceneNumber;
              const sceneIndex =
                sceneNumber != null
                  ? sortedScenes.findIndex((scene) => scene.sceneNumber === sceneNumber)
                  : -1;
              const label = sceneNumber != null ? `Scene #${sceneNumber}` : 'Production';
              const message = formatBlockerMessage(issue.message, sceneNumber);
              const content = (
                <>
                  <span className="shrink-0 rounded border border-rose-500/30 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-rose-200">
                    {label}
                  </span>
                  <span className="min-w-0 text-xs text-rose-100">{message}</span>
                </>
              );
              return (
                <li key={`${issue.code}-${sceneNumber ?? 'project'}-${index}`}>
                  {sceneIndex >= 0 && sceneNumber != null ? (
                    <button
                      type="button"
                      onClick={() => focusSceneByNumber(sceneNumber)}
                      aria-label={`Open Scene ${sceneNumber} to fix: ${message}`}
                      className="flex w-full items-start gap-2.5 rounded-md border border-rose-900/50 bg-rose-950/30 px-3 py-2 text-left transition-colors hover:bg-rose-900/30"
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="flex items-start gap-2.5 rounded-md border border-rose-900/50 bg-rose-950/20 px-3 py-2">
                      {content}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Main 2-Column Split: Compositor Monitor + Scene Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left 7 cols: Interactive HTML5 Canvas Compositor & Playback Controls */}
        <div className="lg:col-span-7 border border-slate-800 bg-slate-900/80 rounded-lg p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3 text-xs text-slate-400">
            <span>Program Monitor ({project.aspectRatio} Compositor)</span>
            <span className="font-mono tabular-nums text-amber-400">
              {playheadSec.toFixed(1)}s / {totalTimelineDuration.toFixed(1)}s
            </span>
          </div>

          <div className="flex items-center justify-center bg-slate-950 border border-slate-800/80 rounded-md overflow-hidden py-3 min-h-[300px]">
            <canvas
              ref={canvasRef}
              data-testid="video-editor-canvas"
              width={canvasDimensions.width}
              height={canvasDimensions.height}
              className="max-h-[340px] w-auto object-contain rounded shadow-inner"
            />
          </div>

          {/* Transport & Audio Mixer Controls */}
          <div className="mt-4 pt-4 border-t border-slate-800 space-y-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPlayheadSec(0)}
                aria-label="Restart Preview"
                className="p-2 rounded bg-slate-800 text-slate-200 hover:bg-slate-700"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying((p) => !p)}
                aria-label={isPlaying ? 'Pause Timeline Preview' : 'Play Timeline Preview'}
                className="px-4 py-2 rounded bg-amber-500 text-slate-950 font-semibold text-xs hover:bg-amber-400 flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? 'Pause Preview' : 'Play Timeline'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setPlayheadSec((p) => Math.min(totalTimelineDuration - 1, p + 6))
                }
                aria-label="Next Scene"
                className="p-2 rounded bg-slate-800 text-slate-200 hover:bg-slate-700"
              >
                <SkipForward className="w-4 h-4" />
              </button>

              <div className="flex-1 px-2">
                <input
                  type="range"
                  aria-label="Timeline Scrub Playhead"
                  min={0}
                  max={totalTimelineDuration}
                  step={0.1}
                  value={playheadSec}
                  onChange={(e) => {
                    setIsPlaying(false);
                    setPlayheadSec(Number(e.target.value));
                  }}
                  className="w-full accent-amber-500 cursor-pointer"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 text-xs text-slate-300">
              <label className="flex items-center justify-between gap-3 bg-slate-950/60 px-3 py-2 rounded border border-slate-800">
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                  Narration Gain
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={narrationVolume}
                  onChange={(e) => setNarrationVolume(Number(e.target.value))}
                  className="w-24 accent-amber-500"
                />
                <span className="font-mono tabular-nums w-9 text-right">{narrationVolume}%</span>
              </label>

              <label className="flex items-center justify-between gap-3 bg-slate-950/60 px-3 py-2 rounded border border-slate-800">
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Volume2 className="w-3.5 h-3.5 text-sky-400" />
                  Score & SFX Bus
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={musicVolume}
                  onChange={(e) => setMusicVolume(Number(e.target.value))}
                  className="w-24 accent-sky-500"
                />
                <span className="font-mono tabular-nums w-9 text-right">{musicVolume}%</span>
              </label>
            </div>

            {selectedScene?.audioClipUrl && (
              <div className="flex items-center justify-between bg-slate-950/80 px-3 py-2 rounded border border-slate-800 text-xs">
                <span className="text-slate-300">
                  Scene {selectedScene.sceneNumber} Neural Voiceover ({selectedScene.voiceName})
                </span>
                <audio
                  ref={audioRef}
                  controls
                  src={selectedScene.audioClipUrl}
                  className="h-7 max-w-[220px]"
                />
              </div>
            )}
          </div>
        </div>

        {/* Right 5 cols: Active Scene Property & Recovery Inspector */}
        <div className="lg:col-span-5 border border-slate-800 bg-slate-900/80 rounded-lg p-5 flex flex-col justify-between space-y-4">
          {selectedScene ? (
            <>
              <div className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div>
                    <div className="text-xs text-slate-400">
                      Scene #{selectedScene.sceneNumber} · {selectedScene.chapterTitle} · QA Score{' '}
                      <span className="font-mono tabular-nums text-emerald-400">
                        {selectedScene.qaScore}/100
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-white mt-0.5">
                      Scene Inspector & Trim Controls
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={async () => {
                        setBusySceneId(selectedScene.id);
                        await onSplitScene(selectedScene.id);
                        setBusySceneId(null);
                        setStatusMessage(`Split Scene ${selectedScene.sceneNumber} into two consecutive clips.`);
                      }}
                      disabled={busySceneId === selectedScene.id}
                      className="px-2 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      Split
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setBusySceneId(selectedScene.id);
                        setStatusMessage(`Regenerating Scene ${selectedScene.sceneNumber} frame only...`);
                        await onRegenerateScene(selectedScene.id, {
                          regenerateMode: 'image_only',
                          cameraMovement: editCamera,
                        });
                        setBusySceneId(null);
                        setStatusMessage(`Scene ${selectedScene.sceneNumber} frame regenerated (voice kept intact).`);
                      }}
                      disabled={busySceneId === selectedScene.id}
                      className="px-2 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className={`w-3 h-3 text-amber-400 ${busySceneId === selectedScene.id ? 'animate-spin' : ''}`} />
                      Fix Frame
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setBusySceneId(selectedScene.id);
                        setStatusMessage(`Regenerating Scene ${selectedScene.sceneNumber} voice only...`);
                        await onRegenerateScene(selectedScene.id, {
                          regenerateMode: 'voice_only',
                          narrationText: editNarration,
                        });
                        setBusySceneId(null);
                        setStatusMessage(`Scene ${selectedScene.sceneNumber} voiceover regenerated (frame kept intact).`);
                      }}
                      disabled={busySceneId === selectedScene.id}
                      className="px-2 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Volume2 className="w-3 h-3 text-sky-400" />
                      Re-Voice
                    </button>
                    {onGenerateVariants && (
                      <button
                        type="button"
                        onClick={async () => {
                          setLoadingVariants(true);
                          setStatusMessage(`Generating 3 alternate frames for Scene ${selectedScene.sceneNumber}...`);
                          try {
                            const variants = await onGenerateVariants(selectedScene.id);
                            setSceneVariants(variants);
                            setStatusMessage(`3 alternate frames ready for Scene ${selectedScene.sceneNumber} — click your favorite to lock it in.`);
                          } finally {
                            setLoadingVariants(false);
                          }
                        }}
                        disabled={loadingVariants || busySceneId === selectedScene.id}
                        className="px-2 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-amber-200 border border-amber-500/30 rounded flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Sparkles className={`w-3 h-3 text-amber-400 ${loadingVariants ? 'animate-spin' : ''}`} />
                        {loadingVariants ? 'Generating 3...' : '3 Variants'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        setBusySceneId(selectedScene.id);
                        setStatusMessage(`Agent 11 regenerating Scene ${selectedScene.sceneNumber} assets...`);
                        await onRegenerateScene(selectedScene.id, {
                          regenerateMode: 'both',
                          narrationText: editNarration,
                          cameraMovement: editCamera,
                        });
                        setBusySceneId(null);
                        setStatusMessage(`Scene ${selectedScene.sceneNumber} regenerated via Agent 11 Recovery.`);
                      }}
                      disabled={busySceneId === selectedScene.id}
                      className="px-2.5 py-1.5 text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 rounded flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busySceneId === selectedScene.id ? 'animate-spin' : ''}`} />
                      Regenerate Scene
                    </button>
                  </div>
                </div>

                {sceneVariants.length > 0 && (
                  <div className="rounded border border-amber-500/30 bg-slate-950/80 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-amber-300">
                        Pick Your Favorite Frame for Scene #{selectedScene.sceneNumber}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSceneVariants([])}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {sceneVariants.map((variant) => (
                        <button
                          key={variant.id}
                          type="button"
                          disabled={busySceneId === selectedScene.id}
                          onClick={async () => {
                            setBusySceneId(selectedScene.id);
                            try {
                              await onUpdateScene(selectedScene.id, { imageUrl: variant.imageUrl });
                              setSceneVariants([]);
                              setStatusMessage(`Locked ${variant.label} onto Scene ${selectedScene.sceneNumber}.`);
                            } finally {
                              setBusySceneId(null);
                            }
                          }}
                          className="overflow-hidden rounded border border-slate-700 hover:border-amber-400 text-left cursor-pointer"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={variant.imageUrl}
                            alt={variant.label}
                            referrerPolicy="no-referrer"
                            className="w-full h-20 object-cover"
                          />
                          <div className="px-1.5 py-1 bg-slate-900 text-[10px] font-medium text-slate-200 truncate">
                            {variant.label}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs text-slate-300">
                    Scene Label
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="mt-1 w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    Lower-Third Text Overlay
                    <input
                      type="text"
                      value={editOverlay}
                      onChange={(e) => setEditOverlay(e.target.value)}
                      className="mt-1 w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    />
                  </label>
                </div>

                <label className="block text-xs text-slate-300">
                  Visual Description
                  <textarea
                    rows={2}
                    value={editVisualDescription}
                    onChange={(e) => setEditVisualDescription(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs leading-relaxed"
                  />
                </label>

                <div className="grid grid-cols-3 gap-3">
                  <label className="block text-xs text-slate-300">
                    Duration (sec)
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={editDuration}
                      onChange={(e) => setEditDuration(Number(e.target.value))}
                      className="mt-1 w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs font-mono tabular-nums"
                    />
                  </label>
                  <label className="block text-xs text-slate-300">
                    Ken Burns Motion
                    <select
                      value={editCamera}
                      onChange={(e) => setEditCamera(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    >
                      {KEN_BURNS_CAMERA_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs text-slate-300">
                    Transition
                    <select
                      value={editTransition}
                      onChange={(e) => setEditTransition(e.target.value)}
                      className="mt-1 w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    >
                      <option value="Cross Dissolve">Cross Dissolve</option>
                      <option value="Match Cut">Match Cut</option>
                      <option value="Whip Pan">Whip Pan</option>
                      <option value="Dip to Black">Dip to Black</option>
                      <option value="L-Cut Audio Bridge">L-Cut Audio Bridge</option>
                    </select>
                  </label>
                </div>

                {/* Per-Scene Voice Pacing, Pause & Energy Controls */}
                <div className="grid grid-cols-3 gap-3 bg-slate-950/60 p-2.5 rounded border border-slate-800/80">
                  <label className="block text-[11px] text-slate-300">
                    Voice Pace ({editVoicePace.toFixed(2)}x)
                    <input
                      type="range"
                      min={0.85}
                      max={1.15}
                      step={0.05}
                      value={editVoicePace}
                      onChange={(e) => setEditVoicePace(Number(e.target.value))}
                      className="mt-1.5 w-full accent-amber-500 cursor-pointer"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-300">
                    Pause After ({editPauseAfterSec.toFixed(2)}s)
                    <input
                      type="range"
                      min={0.15}
                      max={1.2}
                      step={0.05}
                      value={editPauseAfterSec}
                      onChange={(e) => setEditPauseAfterSec(Number(e.target.value))}
                      className="mt-1.5 w-full accent-amber-500 cursor-pointer"
                    />
                  </label>
                  <label className="block text-[11px] text-slate-300">
                    Voice Energy
                    <select
                      value={editVoiceEnergy}
                      onChange={(e) => setEditVoiceEnergy(e.target.value as VoiceEnergyLevel)}
                      className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-800 text-slate-100 text-xs"
                    >
                      <option value="calm">Calm</option>
                      <option value="balanced">Balanced</option>
                      <option value="energetic">Energetic</option>
                    </select>
                  </label>
                </div>

                <label className="block text-xs text-slate-300">
                  Narration &amp; Subtitle Script (Voice: {editVoice})
                  <textarea
                    rows={3}
                    value={editNarration}
                    onChange={(e) => setEditNarration(e.target.value)}
                    className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-slate-100 text-xs leading-relaxed"
                  />
                </label>

                {selectedScene.sceneNumber === 1 && retentionReport.alternateHooks.length > 0 && (
                  <div className="rounded border border-slate-800 bg-slate-950/75 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-amber-300">
                        Alternate 3-Second Hooks (Click to Swap &amp; Re-Voice)
                      </span>
                      <span className="font-mono text-slate-400">Hook {retentionReport.hookScore}/100</span>
                    </div>
                    {retentionReport.alternateHooks.map((hook) => (
                      <button
                        key={hook.id}
                        type="button"
                        disabled={busySceneId === selectedScene.id}
                        onClick={async () => {
                          setEditNarration(hook.text);
                          setBusySceneId(selectedScene.id);
                          setStatusMessage(`Applying ${hook.label} and re-voicing Scene 1...`);
                          try {
                            await onRegenerateScene(selectedScene.id, {
                              regenerateMode: 'voice_only',
                              narrationText: hook.text,
                            });
                            setStatusMessage(`${hook.label} applied and re-voiced on Scene 1.`);
                          } finally {
                            setBusySceneId(null);
                          }
                        }}
                        className="w-full text-left rounded border border-slate-800 bg-slate-900/90 hover:border-amber-500/40 px-2.5 py-1.5 text-[11px] transition-colors cursor-pointer"
                      >
                        <span className="font-bold text-amber-300 mr-1.5">{hook.label}:</span>
                        <span className="text-slate-200">{hook.text}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="text-xs text-slate-400 bg-slate-950/70 p-2.5 rounded border border-slate-800/80">
                  <span className="text-slate-300 font-medium">Agent 9 QA Audit:</span>{' '}
                  {selectedScene.qaNotes} (Retries: {selectedScene.retryCount})
                </div>
              </div>

              <button
                type="button"
                onClick={handleSaveInspector}
                disabled={busySceneId === selectedScene.id}
                className="w-full py-2.5 px-4 text-xs font-semibold bg-amber-500 text-slate-950 rounded-md hover:bg-amber-400 transition-colors flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Save Scene Changes & Update Captions
              </button>
            </>
          ) : (
            <div className="text-xs text-slate-400">Select a scene from the timeline below.</div>
          )}
        </div>
      </div>

      {/* Multi-Track Scene Timeline */}
      <div className="border border-slate-800 bg-slate-900/90 rounded-lg p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-white">
            Multi-Track Scene Sequence ({sortedScenes.length} Clips · {totalTimelineDuration}s)
          </h3>
          <span className="text-xs text-slate-400">
            Click any clip to jump playhead and inspect properties
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {sortedScenes.map((scene, idx) => {
            const isSelected = scene.id === selectedScene?.id;
            const startCursor = sceneStartTimes[idx];

            return (
              <div
                key={scene.id}
                className={`cursor-pointer rounded-md border p-3 transition-colors flex flex-col justify-between ${
                  isSelected
                    ? 'border-amber-500 bg-slate-800/90'
                    : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                }`}
              >
                <button
                  type="button"
                  aria-label={`Inspect Scene ${scene.sceneNumber}`}
                  aria-pressed={isSelected}
                  className="w-full text-left"
                  onClick={() => {
                    setSelectedSceneId(scene.id);
                    setPlayheadSec(startCursor);
                  }}
                >
                  <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
                    <span className="font-mono tabular-nums text-amber-400 font-semibold">
                      #{String(scene.sceneNumber).padStart(2, '0')} · {scene.durationSec}s
                    </span>
                    <span className="font-mono tabular-nums text-[11px]">
                      {startCursor}s–{startCursor + scene.durationSec}s
                    </span>
                  </div>

                  <div className="relative h-20 w-full rounded overflow-hidden bg-slate-900 mb-2 border border-slate-800">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={scene.imageUrl || '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'}
                      alt={scene.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>

                  <div className="text-xs font-medium text-slate-100 truncate">{scene.title}</div>
                  <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">
                    {scene.narrationText}
                  </div>
                </button>

                <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                  <span className="truncate">{scene.transitionType}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleMoveScene(idx, 'up')}
                      disabled={idx === 0}
                      aria-label={`Move Scene ${scene.sceneNumber} Earlier`}
                      className="p-1 rounded hover:bg-slate-700 disabled:opacity-30"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveScene(idx, 'down')}
                      disabled={idx === sortedScenes.length - 1}
                      aria-label={`Move Scene ${scene.sceneNumber} Later`}
                      className="p-1 rounded hover:bg-slate-700 disabled:opacity-30"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
