'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Clapperboard,
  SlidersHorizontal,
  RefreshCw,
  ThumbsUp,
  ThumbsDown,
  Pencil,
  Check,
  X,
  Plus,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Compass,
  Sparkles,
  Scissors,
  ShieldCheck,
  Info,
} from 'lucide-react';
import {
  type DiscoverPreferencesInput,
  type DiscoverPreferencesRecord,
  type DiscoverIdeaProposalRecord,
  type DiscoverSavedIdeaRecord,
  type DiscoverFiltersState,
  type DiscoverFormatType,
  type DiscoverContentGoal,
  type DiscoverEvidenceStatus,
  DEFAULT_DISCOVER_PREFERENCES,
  DISCOVER_PLATFORM_OPTIONS,
  DISCOVER_CONTENT_GOALS,
  DISCOVER_REGION_OPTIONS,
  DISCOVER_LANGUAGE_OPTIONS,
  DISCOVER_SHORT_DURATIONS,
  DISCOVER_LONG_DURATIONS,
  DISCOVER_EVIDENCE_LABELS,
  buildPhaseD1DemoProposals,
  computeDiscoverIdeaMatchScore,
  computePreferenceFingerprint,
  createStableDiscoverId,
  filterDiscoverProposals,
  formatDurationLabel,
  getContentGoalLabel,
  getLanguageLabel,
  getRegionLabel,
  validateAndNormalizePreferences,
} from '@/src/lib/discover-ideas.ts';
import type { DiscoverTrendEvidencePayload } from '@/src/lib/discover-evidence-repository.ts';
import type { DiscoverBatchProvenance } from '@/src/lib/discover-repository.ts';
import {
  buildCreateHandoffFromProposal,
  buildShortClipHandoffFromLongFormProposal,
  type DiscoverIdeaCreateHandoff,
} from '@/src/lib/discover-handoff.ts';
import DiscoverTrendEvidencePanel from './DiscoverTrendEvidencePanel.tsx';

export type { DiscoverIdeaCreateHandoff };

interface DiscoverIdeasWorkspaceProps {
  idToken: string;
  isAuthenticated: boolean;
  onSendIdeaToCreateVideo: (handoff: DiscoverIdeaCreateHandoff) => void;
  onOpenLinkedProject?: (projectId: number) => void;
}

type DiscoverTabId = 'short_form' | 'long_form' | 'saved';

function buildLocalPreviewState(prefs: DiscoverPreferencesInput): {
  preferences: DiscoverPreferencesRecord;
  shortFormProposals: DiscoverIdeaProposalRecord[];
  longFormProposals: DiscoverIdeaProposalRecord[];
} {
  const fp = computePreferenceFingerprint(prefs);
  const now = new Date().toISOString();
  return {
    preferences: {
      ...prefs,
      id: 'dpref_preview_local',
      userUid: 'preview_guest',
      preferenceFingerprint: fp,
      createdAt: now,
      updatedAt: now,
    },
    shortFormProposals: buildPhaseD1DemoProposals({
      prefs,
      batchId: 'dbatch_preview_short',
      formatType: 'short_form',
      count: 4,
      offset: 0,
    }),
    longFormProposals: buildPhaseD1DemoProposals({
      prefs,
      batchId: 'dbatch_preview_long',
      formatType: 'long_form',
      count: 3,
      offset: 0,
    }),
  };
}

export default function DiscoverIdeasWorkspace({
  idToken,
  isAuthenticated,
  onSendIdeaToCreateVideo,
  onOpenLinkedProject,
}: DiscoverIdeasWorkspaceProps) {
  const initialPreview = useMemo(() => buildLocalPreviewState(DEFAULT_DISCOVER_PREFERENCES), []);

  const [activeTab, setActiveTab] = useState<DiscoverTabId>('short_form');
  const [loading, setLoading] = useState<boolean>(isAuthenticated);
  const [savingPrefs, setSavingPrefs] = useState<boolean>(false);
  const [resettingFeedback, setResettingFeedback] = useState<boolean>(false);
  const [busyIdeaId, setBusyIdeaId] = useState<string | null>(null);
  const [prefsExpanded, setPrefsExpanded] = useState<boolean>(false);

  const [preferences, setPreferences] = useState<DiscoverPreferencesRecord>(
    initialPreview.preferences
  );
  const [shortFormProposals, setShortFormProposals] = useState<DiscoverIdeaProposalRecord[]>(
    initialPreview.shortFormProposals
  );
  const [longFormProposals, setLongFormProposals] = useState<DiscoverIdeaProposalRecord[]>(
    initialPreview.longFormProposals
  );
  const [savedIdeas, setSavedIdeas] = useState<DiscoverSavedIdeaRecord[]>([]);
  const [dismissedCount, setDismissedCount] = useState<number>(0);
  const [trendEvidence, setTrendEvidence] = useState<DiscoverTrendEvidencePayload | null>(null);
  const [latestBatches, setLatestBatches] = useState<{
    shortForm: DiscoverBatchProvenance | null;
    longForm: DiscoverBatchProvenance | null;
  }>({ shortForm: null, longForm: null });
  const [generatingFormat, setGeneratingFormat] = useState<DiscoverFormatType | null>(null);
  const [lastGenerationInfo, setLastGenerationInfo] = useState<{
    formatType: DiscoverFormatType;
    modelUsed: string;
    evidenceBasisMode: string;
    evidenceUsedCount: number;
    repairAttemptsUsed: number;
    preservedSavedCount: number;
    trendExhausted?: boolean;
    trendExhaustionNotice?: string | null;
  } | null>(null);

  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Editable Preferences Draft Form State
  const [formNiche, setFormNiche] = useState<string>(DEFAULT_DISCOVER_PREFERENCES.primaryNiche);
  const [formSubniches, setFormSubniches] = useState<string[]>(
    DEFAULT_DISCOVER_PREFERENCES.subniches
  );
  const [newSubnicheInput, setNewSubnicheInput] = useState<string>('');
  const [formAudience, setFormAudience] = useState<string>(DEFAULT_DISCOVER_PREFERENCES.audience);
  const [formRegion, setFormRegion] = useState<string>(DEFAULT_DISCOVER_PREFERENCES.region);
  const [formLanguage, setFormLanguage] = useState<string>(DEFAULT_DISCOVER_PREFERENCES.language);
  const [formPlatforms, setFormPlatforms] = useState<string[]>(
    DEFAULT_DISCOVER_PREFERENCES.preferredPlatforms
  );
  const [formGoal, setFormGoal] = useState<DiscoverContentGoal>(
    DEFAULT_DISCOVER_PREFERENCES.contentGoal
  );
  const [formTone, setFormTone] = useState<string>(DEFAULT_DISCOVER_PREFERENCES.tone);
  const [formShortSec, setFormShortSec] = useState<number>(
    DEFAULT_DISCOVER_PREFERENCES.shortFormDurationSec
  );
  const [formLongSec, setFormLongSec] = useState<number>(
    DEFAULT_DISCOVER_PREFERENCES.longFormDurationSec
  );
  const [formAvoidTopics, setFormAvoidTopics] = useState<string[]>(
    DEFAULT_DISCOVER_PREFERENCES.topicsToAvoid
  );
  const [newAvoidInput, setNewAvoidInput] = useState<string>('');
  const [autoGenerateOnSave, setAutoGenerateOnSave] = useState<boolean>(true);
  const [prefsFormError, setPrefsFormError] = useState<string | null>(null);

  // Filters State
  const [filters, setFilters] = useState<DiscoverFiltersState>({
    niche: 'all',
    duration: 'all',
    regionLanguage: 'all',
    contentGoal: 'all',
    evidenceType: 'all',
  });

  // Inline Prompt Editing State
  const [editingPromptIdeaId, setEditingPromptIdeaId] = useState<string | null>(null);
  const [promptDraftText, setPromptDraftText] = useState<string>('');

  // Expandable details per card
  const [expandedOutlines, setExpandedOutlines] = useState<Record<string, boolean>>({});
  const [expandedMatchScores, setExpandedMatchScores] = useState<Record<string, boolean>>({});

  // Phase D6: Stale-request AbortControllers, monotonic sequence counters, view tracking, & keyboard tab refs
  const workspaceSeqRef = useRef(0);
  const workspaceAbortRef = useRef<AbortController | null>(null);
  const generateSeqRef = useRef(0);
  const generateAbortRef = useRef<AbortController | null>(null);
  const reportedViewedIdsRef = useRef<Set<string>>(new Set());
  const autoUpgradedKeysRef = useRef<Set<string>>(new Set());
  const tabButtonRefs = useRef<Record<DiscoverTabId, HTMLButtonElement | null>>({
    short_form: null,
    long_form: null,
    saved: null,
  });

  useEffect(() => {
    return () => {
      workspaceAbortRef.current?.abort();
      generateAbortRef.current?.abort();
    };
  }, []);

  // Keyboard Escape cancels inline prompt editing or closes the Niche Profile drawer
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (editingPromptIdeaId) {
        setEditingPromptIdeaId(null);
      } else if (prefsExpanded) {
        setPrefsExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingPromptIdeaId, prefsExpanded]);

  const syncFormFromPreferences = useCallback((prefs: DiscoverPreferencesRecord) => {
    setFormNiche(prefs.primaryNiche);
    setFormSubniches(prefs.subniches);
    setFormAudience(prefs.audience);
    setFormRegion(prefs.region);
    setFormLanguage(prefs.language);
    setFormPlatforms(prefs.preferredPlatforms);
    setFormGoal(prefs.contentGoal);
    setFormTone(prefs.tone);
    setFormShortSec(prefs.shortFormDurationSec);
    setFormLongSec(prefs.longFormDurationSec);
    setFormAvoidTopics(prefs.topicsToAvoid);
  }, []);

  const applyServerPayload = useCallback(
    (data: {
      preferences?: DiscoverPreferencesRecord;
      shortFormProposals?: DiscoverIdeaProposalRecord[];
      longFormProposals?: DiscoverIdeaProposalRecord[];
      savedIdeas?: DiscoverSavedIdeaRecord[];
      latestBatches?: {
        shortForm: DiscoverBatchProvenance | null;
        longForm: DiscoverBatchProvenance | null;
      };
      dismissedCount?: number;
      trendEvidence?: DiscoverTrendEvidencePayload | null;
    }) => {
      if (data.preferences) {
        setPreferences(data.preferences);
        syncFormFromPreferences(data.preferences);
      }
      if (Array.isArray(data.shortFormProposals)) {
        setShortFormProposals(data.shortFormProposals);
      }
      if (Array.isArray(data.longFormProposals)) {
        setLongFormProposals(data.longFormProposals);
      }
      if (Array.isArray(data.savedIdeas)) {
        setSavedIdeas(data.savedIdeas);
      }
      if (data.latestBatches) {
        setLatestBatches(data.latestBatches);
      }
      if (typeof data.dismissedCount === 'number') {
        setDismissedCount(data.dismissedCount);
      }
      if (data.trendEvidence !== undefined) {
        setTrendEvidence(data.trendEvidence);
      }
    },
    [syncFormFromPreferences]
  );

  const loadWorkspace = useCallback(async () => {
    if (!isAuthenticated || !idToken) {
      setLoading(false);
      return;
    }
    workspaceAbortRef.current?.abort();
    const controller = new AbortController();
    workspaceAbortRef.current = controller;
    const seq = ++workspaceSeqRef.current;

    setLoading(true);
    try {
      const res = await fetch('/api/discover', {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      const data = await res.json();
      if (seq !== workspaceSeqRef.current) return;
      if (res.ok) {
        applyServerPayload(data);
      } else {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Could not load Discover Ideas workspace.',
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (seq !== workspaceSeqRef.current) return;
      setStatusMessage({
        type: 'error',
        text: 'Network error loading Discover Ideas workspace.',
      });
    } finally {
      if (seq === workspaceSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isAuthenticated, idToken, applyServerPayload]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadWorkspace();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadWorkspace]);

  const handleAddSubniche = () => {
    const cleaned = newSubnicheInput.trim();
    if (!cleaned) return;
    if (formSubniches.length >= 5) {
      setPrefsFormError('You can save up to 5 subniches.');
      return;
    }
    if (formSubniches.some((s) => s.toLowerCase() === cleaned.toLowerCase())) {
      setNewSubnicheInput('');
      return;
    }
    setPrefsFormError(null);
    setFormSubniches((prev) => [...prev, cleaned]);
    setNewSubnicheInput('');
  };

  const handleRemoveSubniche = (target: string) => {
    setFormSubniches((prev) => prev.filter((item) => item !== target));
  };

  const handleAddAvoidTopic = () => {
    const cleaned = newAvoidInput.trim();
    if (!cleaned) return;
    if (formAvoidTopics.length >= 15) {
      setPrefsFormError('You can list up to 15 topics to avoid.');
      return;
    }
    if (formAvoidTopics.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setNewAvoidInput('');
      return;
    }
    setPrefsFormError(null);
    setFormAvoidTopics((prev) => [...prev, cleaned]);
    setNewAvoidInput('');
  };

  const handleRemoveAvoidTopic = (target: string) => {
    setFormAvoidTopics((prev) => prev.filter((item) => item !== target));
  };

  const handleTogglePlatform = (platform: string) => {
    setFormPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrefsFormError(null);

    const payload: DiscoverPreferencesInput = {
      primaryNiche: formNiche,
      subniches: formSubniches,
      audience: formAudience,
      region: formRegion,
      language: formLanguage,
      preferredPlatforms: formPlatforms,
      contentGoal: formGoal,
      tone: formTone,
      shortFormDurationSec: formShortSec,
      longFormDurationSec: formLongSec,
      topicsToAvoid: formAvoidTopics,
    };

    const validated = validateAndNormalizePreferences(payload);
    if (!validated.valid) {
      setPrefsFormError(validated.error);
      return;
    }

    // Local preview mode (when unauthenticated in preview shell)
    if (!isAuthenticated || !idToken) {
      const prevFp = preferences.preferenceFingerprint;
      const nextState = buildLocalPreviewState(validated.data);
      const changed = prevFp !== nextState.preferences.preferenceFingerprint;
      setPreferences(nextState.preferences);
      syncFormFromPreferences(nextState.preferences);
      if (changed) {
        const invalidatedCount = shortFormProposals.length + longFormProposals.length;
        setShortFormProposals(nextState.shortFormProposals);
        setLongFormProposals(nextState.longFormProposals);
        setFilters({
          niche: 'all',
          duration: 'all',
          regionLanguage: 'all',
          contentGoal: 'all',
          evidenceType: 'all',
        });
        setStatusMessage({
          type: 'success',
          text: `Niche profile updated in preview. Replaced ${invalidatedCount} incompatible pending suggestions while keeping ${savedIdeas.length} saved idea${savedIdeas.length === 1 ? '' : 's'}. Sign in with Google to save permanently to PostgreSQL.`,
        });
      } else {
        setStatusMessage({
          type: 'info',
          text: 'Preferences are already up to date.',
        });
      }
      setPrefsExpanded(false);
      return;
    }

    // Abort any stale in-flight idea generation before updating preferences
    generateAbortRef.current?.abort();
    generateSeqRef.current += 1;
    setGeneratingFormat(null);

    setSavingPrefs(true);
    try {
      const res = await fetch('/api/discover/preferences', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(validated.data),
      });
      const data = await res.json();
      if (!res.ok) {
        setPrefsFormError(data.error || 'Failed to save preferences.');
      } else {
        applyServerPayload(data);
        setFilters({
          niche: 'all',
          duration: 'all',
          regionLanguage: 'all',
          contentGoal: 'all',
          evidenceType: 'all',
        });
        setPrefsExpanded(false);

        const savedPrefs = (data.preferences || preferences) as DiscoverPreferencesRecord;
        if (data.preferencesChanged && autoGenerateOnSave) {
          const targetFormat: DiscoverFormatType =
            activeTab === 'long_form' ? 'long_form' : 'short_form';
          autoUpgradedKeysRef.current.add(
            `${savedPrefs.preferenceFingerprint}:${targetFormat}`
          );
          setStatusMessage({
            type: 'info',
            text: `Saved "${savedPrefs.primaryNiche}" profile — fetching public trend signals and synthesizing fresh AI ideas...`,
          });

          let latestCatId = trendEvidence?.categoryId;
          try {
            const evRes = await fetch('/api/discover/evidence', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({
                query: savedPrefs.primaryNiche,
                region: savedPrefs.region,
                language: savedPrefs.language,
                forceRefresh: true,
              }),
            });
            const evData = await evRes.json();
            if (evRes.ok && evData.evidence) {
              setTrendEvidence(evData.evidence);
              latestCatId = evData.evidence.categoryId;
            }
          } catch {
            // Non-fatal: Ollama ideation still works with cached/niche inspiration
          }

          await handleGenerateNewIdeas(targetFormat, savedPrefs, latestCatId);
        } else {
          setStatusMessage({
            type: 'success',
            text: data.preferencesChanged
              ? `Saved niche profile. Invalidated ${data.invalidatedProposalCount} incompatible pending suggestion${data.invalidatedProposalCount === 1 ? '' : 's'} and preserved ${data.preservedSavedCount} saved idea${data.preservedSavedCount === 1 ? '' : 's'}.`
              : 'Niche profile saved with no pending feed changes needed.',
          });
        }
      }
    } catch {
      setPrefsFormError('Network error while saving preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const runCardAction = async (
    action:
      | 'save'
      | 'unsave'
      | 'dismiss'
      | 'replace'
      | 'more_like_this'
      | 'edit_prompt'
      | 'restore_demo_batch',
    params: {
      idea?: DiscoverIdeaProposalRecord;
      videoPrompt?: string;
      formatType?: DiscoverFormatType;
      feedbackType?: 'not_interested' | 'already_covered' | 'too_similar' | 'avoid_topic';
      topicNote?: string;
    }
  ) => {
    const idea = params.idea;

    // Guest preview mode local state execution (never pretends server persistence)
    if (!isAuthenticated || !idToken) {
      if (action === 'restore_demo_batch') {
        const targetFormat = params.formatType || 'short_form';
        const batch = buildPhaseD1DemoProposals({
          prefs: preferences,
          batchId: createStableDiscoverId('dbatch'),
          formatType: targetFormat,
          count: targetFormat === 'short_form' ? 4 : 3,
          offset: (dismissedCount + 1) % 3,
        });
        if (targetFormat === 'short_form') {
          setShortFormProposals(batch);
        } else {
          setLongFormProposals(batch);
        }
        setStatusMessage({
          type: 'success',
          text: `Restored ${batch.length} demo ${targetFormat === 'short_form' ? 'short-form' : 'long-form'} ideas.`,
        });
        return;
      }

      if (!idea) return;

      const updateList = (
        setter: React.Dispatch<React.SetStateAction<DiscoverIdeaProposalRecord[]>>,
        fn: (list: DiscoverIdeaProposalRecord[]) => DiscoverIdeaProposalRecord[]
      ) => setter((prev) => fn(prev));

      const targetSetter =
        idea.formatType === 'short_form' ? setShortFormProposals : setLongFormProposals;

      if (action === 'save') {
        const already = savedIdeas.some((s) => s.ideaId === idea.id);
        if (!already) {
          const now = new Date().toISOString();
          const newSaved: DiscoverSavedIdeaRecord = {
            id: `dsave_preview_${idea.id}`,
            ideaId: idea.id,
            status: 'saved',
            editedPrompt: idea.videoPrompt,
            notes: null,
            savedAt: now,
            updatedAt: now,
            snapshot: { ...idea, isSaved: true },
          };
          setSavedIdeas((prev) => [newSaved, ...prev]);
        }
        updateList(targetSetter, (list) =>
          list.map((item) =>
            item.id === idea.id ? { ...item, isSaved: true, status: 'saved' } : item
          )
        );
        setStatusMessage({ type: 'success', text: `Saved "${idea.title}" to Saved ideas.` });
        return;
      }

      if (action === 'unsave') {
        setSavedIdeas((prev) => prev.filter((s) => s.ideaId !== idea.id));
        updateList(targetSetter, (list) =>
          list.map((item) =>
            item.id === idea.id ? { ...item, isSaved: false, status: 'active' } : item
          )
        );
        setStatusMessage({ type: 'info', text: `Removed "${idea.title}" from Saved ideas.` });
        return;
      }

      if (action === 'dismiss') {
        updateList(targetSetter, (list) => list.filter((item) => item.id !== idea.id));
        setDismissedCount((c) => c + 1);
        const reasonLabel =
          params.feedbackType === 'already_covered'
            ? 'already covered'
            : params.feedbackType === 'avoid_topic'
            ? `avoid topic "${params.topicNote || idea.niche}"`
            : 'not interested';
        setStatusMessage({
          type: 'info',
          text: `Dismissed "${idea.title}" (${reasonLabel}).`,
        });
        return;
      }

      if (action === 'edit_prompt') {
        const cleaned = (params.videoPrompt || '').trim();
        if (cleaned.length < 10) {
          setStatusMessage({
            type: 'error',
            text: 'Prompt must be at least 10 characters long.',
          });
          return;
        }
        updateList(targetSetter, (list) =>
          list.map((item) => (item.id === idea.id ? { ...item, videoPrompt: cleaned } : item))
        );
        setSavedIdeas((prev) =>
          prev.map((s) =>
            s.ideaId === idea.id
              ? {
                  ...s,
                  editedPrompt: cleaned,
                  snapshot: { ...s.snapshot, videoPrompt: cleaned },
                }
              : s
          )
        );
        setEditingPromptIdeaId(null);
        setStatusMessage({
          type: 'success',
          text: `Updated prompt for "${idea.title}".`,
        });
        return;
      }

      if (action === 'replace' || action === 'more_like_this') {
        const currentList =
          idea.formatType === 'short_form' ? shortFormProposals : longFormProposals;
        const excludeTitles = [
          ...currentList.map((i) => i.title),
          ...savedIdeas.map((s) => s.snapshot.title),
        ];
        const fresh = buildPhaseD1DemoProposals({
          prefs: preferences,
          batchId: idea.batchId,
          formatType: idea.formatType,
          count: 1,
          offset: excludeTitles.length + 1,
          excludeTitles,
          focusSubniche: action === 'more_like_this' ? idea.niche : undefined,
        });

        if (action === 'replace') {
          updateList(targetSetter, (list) => {
            const without = list.filter((item) => item.id !== idea.id);
            return fresh[0] ? [fresh[0], ...without] : without;
          });
          setStatusMessage({
            type: 'success',
            text: fresh[0]
              ? `Replaced "${idea.title}" with "${fresh[0].title}".`
              : `Removed "${idea.title}". All current demo angles have been shown.`,
          });
        } else {
          if (fresh[0]) {
            updateList(targetSetter, (list) => [fresh[0], ...list]);
            setStatusMessage({
              type: 'success',
              text: `Added another demo angle in "${idea.niche}": "${fresh[0].title}".`,
            });
          } else {
            setStatusMessage({
              type: 'info',
              text: `Recorded "More like this" for "${idea.niche}". All demo templates have been shown.`,
            });
          }
        }
        return;
      }
      return;
    }

    // Authenticated PostgreSQL persistence via /api/discover/actions
    setBusyIdeaId(idea?.id || action);
    try {
      const res = await fetch('/api/discover/actions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          action,
          ideaId: idea?.id,
          videoPrompt: params.videoPrompt,
          formatType: params.formatType,
          feedbackType: params.feedbackType,
          topicNote: params.topicNote,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Could not complete action.',
        });
      } else {
        applyServerPayload(data);
        if (action === 'edit_prompt') {
          setEditingPromptIdeaId(null);
        }
        setStatusMessage({
          type: 'success',
          text: data.message || 'Updated Discover Ideas.',
        });
      }
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Network error performing action.',
      });
    } finally {
      setBusyIdeaId(null);
    }
  };

  const handleGenerateNewIdeas = useCallback(
    async (
      formatType: DiscoverFormatType,
      prefsOverride?: DiscoverPreferencesRecord,
      categoryIdOverride?: string
    ) => {
      setStatusMessage(null);

      // Honest guard in guest preview mode — never fabricate AI ideas without Ollama Cloud
      if (!isAuthenticated || !idToken) {
        setStatusMessage({
          type: 'info',
          text: 'Sign in with Google or email to synthesize new personalized ideas through Ollama Cloud. Starter cards remain clearly labeled as Demo content until you sign in.',
        });
        return;
      }

      const activePrefs = prefsOverride || preferences;

      generateAbortRef.current?.abort();
      const controller = new AbortController();
      generateAbortRef.current = controller;
      const seq = ++generateSeqRef.current;

      setGeneratingFormat(formatType);
      try {
        const res = await fetch('/api/discover/generate', {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            formatType,
            requestedDurationSec:
              formatType === 'long_form'
                ? activePrefs.longFormDurationSec
                : activePrefs.shortFormDurationSec,
            count: formatType === 'long_form' ? 4 : 6,
            categoryId: categoryIdOverride ?? trendEvidence?.categoryId,
            expectedPreferenceFingerprint: activePrefs.preferenceFingerprint,
          }),
        });
        const data = await res.json();
        if (seq !== generateSeqRef.current) return;

      if (res.status === 409 && data.staleRequest) {
        setStatusMessage({
          type: 'info',
          text:
            data.error ||
            'Your niche profile changed while ideas were generating. Refreshing your workspace now.',
        });
        void loadWorkspace();
        return;
      }

      if (!res.ok) {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Could not generate new ideas right now.',
        });
        return;
      }

      applyServerPayload(data);
      const gen = data.generation as
        | {
            status?: string;
            modelUsed?: string;
            evidenceBasisMode?: string;
            evidenceUsedCount?: number;
            repairAttemptsUsed?: number;
            preservedSavedCount?: number;
            trendExhausted?: boolean;
            trendExhaustionNotice?: string | null;
            notice?: string;
          }
        | undefined;

      if (gen?.status === 'ok') {
        setLastGenerationInfo({
          formatType,
          modelUsed: gen.modelUsed || 'Ollama Cloud',
          evidenceBasisMode: gen.evidenceBasisMode || 'no_evidence_niche_inspiration',
          evidenceUsedCount: gen.evidenceUsedCount ?? 0,
          repairAttemptsUsed: gen.repairAttemptsUsed ?? 0,
          preservedSavedCount: gen.preservedSavedCount ?? savedIdeas.length,
          trendExhausted: gen.trendExhausted,
          trendExhaustionNotice: gen.trendExhaustionNotice,
        });
        setStatusMessage({
          type: 'success',
          text:
            gen.notice ||
            `Generated fresh ${formatType === 'long_form' ? 'long-form' : 'short-form'} ideas via Ollama Cloud.`,
        });
      } else {
        setStatusMessage({
          type: gen?.status === 'ollama_unconfigured' ? 'info' : 'error',
          text:
            gen?.notice ||
            'Ollama Cloud could not generate ideas right now. Your existing cards and saved ideas were left unchanged.',
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (seq !== generateSeqRef.current) return;
      setStatusMessage({
        type: 'error',
        text: 'Network error contacting Ollama idea generation service.',
      });
      } finally {
        if (seq === generateSeqRef.current) {
          setGeneratingFormat(null);
        }
      }
    },
    [isAuthenticated, idToken, preferences, trendEvidence, applyServerPayload, loadWorkspace, savedIdeas.length]
  );

  // Automatically upgrade authenticated users out of initial "Demo content" batches into real Ollama Cloud ideas
  useEffect(() => {
    if (!isAuthenticated || !idToken || loading || generatingFormat !== null || savingPrefs) return;
    if (activeTab === 'saved') return;

    const currentList = activeTab === 'long_form' ? longFormProposals : shortFormProposals;
    const hasOnlyDemo = currentList.length > 0 && currentList.every((c) => c.isDemo);
    if (!hasOnlyDemo) return;

    const upgradeKey = `${preferences.preferenceFingerprint}:${activeTab}`;
    if (autoUpgradedKeysRef.current.has(upgradeKey)) return;
    autoUpgradedKeysRef.current.add(upgradeKey);

    const timer = window.setTimeout(() => {
      void handleGenerateNewIdeas(activeTab);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [
    isAuthenticated,
    idToken,
    loading,
    generatingFormat,
    savingPrefs,
    activeTab,
    shortFormProposals,
    longFormProposals,
    preferences.preferenceFingerprint,
    handleGenerateNewIdeas,
  ]);

  const handleResetFeedbackSignals = async () => {
    setResettingFeedback(true);
    setStatusMessage(null);
    try {
      if (!isAuthenticated || !idToken) {
        setDismissedCount(0);
        setStatusMessage({
          type: 'info',
          text: `Feedback signals reset locally. All ${savedIdeas.length} saved idea${savedIdeas.length === 1 ? '' : 's'} preserved.`,
        });
        return;
      }

      const res = await fetch('/api/discover/compliance', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          resetFeedbackHistory: true,
          pruneStaleInactiveProposals: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage({
          type: 'error',
          text: data.error || 'Could not reset feedback signals right now.',
        });
        return;
      }

      applyServerPayload(data);
      setStatusMessage({
        type: 'success',
        text:
          data.cleanup?.message ||
          `Feedback signals reset while preserving all ${savedIdeas.length} saved ideas.`,
      });
    } catch {
      setStatusMessage({
        type: 'error',
        text: 'Network error while updating Discover privacy settings.',
      });
    } finally {
      setResettingFeedback(false);
    }
  };

  // Compute filter dropdown options from current ideas + saved ideas
  const allVisiblePool = useMemo(() => {
    const savedSnapshots = savedIdeas.map((s) => s.snapshot);
    return [...shortFormProposals, ...longFormProposals, ...savedSnapshots];
  }, [shortFormProposals, longFormProposals, savedIdeas]);

  const availableNiches = useMemo(() => {
    const set = new Set<string>([preferences.primaryNiche, ...preferences.subniches]);
    for (const item of allVisiblePool) {
      if (item.niche) set.add(item.niche);
    }
    return Array.from(set);
  }, [preferences, allVisiblePool]);

  const availableRegionLanguages = useMemo(() => {
    const set = new Set<string>([`${preferences.region}/${preferences.language}`]);
    for (const item of allVisiblePool) {
      set.add(`${item.region}/${item.language}`);
    }
    return Array.from(set);
  }, [preferences, allVisiblePool]);

  const hasActiveFilters =
    filters.niche !== 'all' ||
    filters.duration !== 'all' ||
    filters.regionLanguage !== 'all' ||
    filters.contentGoal !== 'all' ||
    filters.evidenceType !== 'all';

  const resetFilters = () => {
    setFilters({
      niche: 'all',
      duration: 'all',
      regionLanguage: 'all',
      contentGoal: 'all',
      evidenceType: 'all',
    });
  };

  const filteredShortForm = useMemo(
    () => filterDiscoverProposals(shortFormProposals, filters),
    [shortFormProposals, filters]
  );

  const filteredLongForm = useMemo(
    () => filterDiscoverProposals(longFormProposals, filters),
    [longFormProposals, filters]
  );

  const filteredSaved = useMemo(() => {
    const snapshots = savedIdeas.map((s) => s.snapshot);
    const matchingIds = new Set(filterDiscoverProposals(snapshots, filters).map((i) => i.id));
    return savedIdeas.filter((s) => matchingIds.has(s.ideaId));
  }, [savedIdeas, filters]);

  const activeCards: DiscoverIdeaProposalRecord[] = useMemo(
    () =>
      activeTab === 'short_form'
        ? filteredShortForm
        : activeTab === 'long_form'
        ? filteredLongForm
        : filteredSaved.map((s) => s.snapshot),
    [activeTab, filteredShortForm, filteredLongForm, filteredSaved]
  );

  // Phase D6: Record batched private `idea_viewed` events once per visible idea ID (authenticated only)
  const activeCardIdsKey = useMemo(
    () => activeCards.map((c) => c.id).join(','),
    [activeCards]
  );

  useEffect(() => {
    if (!isAuthenticated || !idToken || loading || !activeCardIdsKey) return;
    const ids = activeCardIdsKey
      .split(',')
      .filter((id) => id.startsWith('didea_') && !reportedViewedIdsRef.current.has(id))
      .slice(0, 12);
    if (ids.length === 0) return;

    const timer = window.setTimeout(() => {
      ids.forEach((id) => reportedViewedIdsRef.current.add(id));
      void fetch('/api/discover/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          eventType: 'idea_viewed',
          ideaIds: ids,
          sourceTab: activeTab,
        }),
      }).catch(() => {
        // Non-fatal background product event
      });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [isAuthenticated, idToken, loading, activeCardIdsKey, activeTab]);

  const handleTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const order: DiscoverTabId[] = ['short_form', 'long_form', 'saved'];
    const currentIdx = order.indexOf(activeTab);
    let nextTab: DiscoverTabId | null = null;
    if (e.key === 'ArrowRight') nextTab = order[(currentIdx + 1) % order.length];
    else if (e.key === 'ArrowLeft') nextTab = order[(currentIdx - 1 + order.length) % order.length];
    else if (e.key === 'Home') nextTab = order[0];
    else if (e.key === 'End') nextTab = order[order.length - 1];

    if (nextTab) {
      e.preventDefault();
      setActiveTab(nextTab);
      tabButtonRefs.current[nextTab]?.focus();
    }
  };

  const rawActiveTabCount =
    activeTab === 'short_form'
      ? shortFormProposals.length
      : activeTab === 'long_form'
      ? longFormProposals.length
      : savedIdeas.length;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="text-amber-400 font-medium">Discover Ideas</span>
            <span aria-hidden="true">·</span>
            <span>Discover → Choose an idea → Make it yours → Create the video</span>
          </div>
          <h1
            className="text-2xl sm:text-3xl font-bold text-white tracking-tight"
            style={{ textWrap: 'balance' }}
          >
            Niche Video Ideas &amp; Prompt Discovery
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
            Configure your niche, audience, and preferred video lengths to review structured
            short-form and long-form production prompts before opening the video workflow.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setPrefsExpanded((open) => !open)}
            aria-expanded={prefsExpanded}
            className="px-4 py-2 text-xs font-semibold rounded-md border border-slate-700 bg-slate-900 text-slate-100 hover:bg-slate-800 transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400" />
            {prefsExpanded ? 'Hide Niche Profile' : 'Edit Niche Profile'}
          </button>
        </div>
      </div>

      {/* Honest Disclosure Notice — Distinguishes Ollama "New ideas" vs. YouTube "Update trend data" */}
      <div
        role="note"
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-lg border border-slate-800 bg-slate-900/80 text-xs text-slate-300"
      >
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="text-slate-100 font-medium">
              Honest Ideation Controls: &ldquo;New ideas&rdquo; vs. &ldquo;Update trend data&rdquo;
            </p>
            <p className="text-slate-400">
              Use <strong className="text-slate-200 font-medium">New ideas</strong> to ask Ollama
              Cloud for fresh original angles from currently available evidence (preserving Saved
              ideas and avoiding duplicates). Use{' '}
              <strong className="text-slate-200 font-medium">Update trend data</strong> below when
              you want to re-check YouTube Data API v3. Starter cards stay labeled as Demo content
              until replaced by an Ollama batch.
            </p>
          </div>
        </div>
        <div className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
          Evidence checked:{' '}
          {trendEvidence?.lastCheckedAt
            ? new Date(trendEvidence.lastCheckedAt).toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })
            : 'Not connected'}
        </div>
      </div>

      {/* Phase D2 Real Trend-Evidence Ingestion Panel (YouTube Data API v3) */}
      <DiscoverTrendEvidencePanel
        preferences={preferences}
        isAuthenticated={isAuthenticated}
        idToken={idToken}
        initialEvidence={trendEvidence}
        onEvidenceUpdated={(nextEvidence) => setTrendEvidence(nextEvidence)}
        hasOnlyDemoCards={
          activeTab !== 'saved' &&
          (activeTab === 'long_form' ? longFormProposals : shortFormProposals).length > 0 &&
          (activeTab === 'long_form' ? longFormProposals : shortFormProposals).every(
            (item) => item.isDemo
          )
        }
        isSynthesizingIdeas={generatingFormat !== null}
        onSynthesizeIdeasFromEvidence={() =>
          void handleGenerateNewIdeas(activeTab === 'long_form' ? 'long_form' : 'short_form')
        }
      />

      {/* Feedback Status Banner */}
      {statusMessage && (
        <div
          role="status"
          className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-xs ${
            statusMessage.type === 'error'
              ? 'border-rose-800 bg-rose-950/50 text-rose-200'
              : statusMessage.type === 'success'
              ? 'border-emerald-800 bg-emerald-950/50 text-emerald-200'
              : 'border-slate-700 bg-slate-900 text-slate-200'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-slate-300 hover:text-white underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Active Niche Profile Summary Bar */}
      <section
        aria-label="Current niche profile summary"
        className="rounded-lg border border-slate-800 bg-slate-900/60 p-4 space-y-3"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              <span className="text-white font-semibold">{preferences.primaryNiche}</span>
              <span aria-hidden="true">·</span>
              <span>{preferences.audience}</span>
              <span aria-hidden="true">·</span>
              <span>
                {getRegionLabel(preferences.region)} / {getLanguageLabel(preferences.language)}
              </span>
              <span aria-hidden="true">·</span>
              <span>Goal: {getContentGoalLabel(preferences.contentGoal)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                Short {formatDurationLabel(preferences.shortFormDurationSec)} / Long{' '}
                {formatDurationLabel(preferences.longFormDurationSec)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              <span>Tone: {preferences.tone}</span>
              {preferences.subniches.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Subniches: {preferences.subniches.join(', ')}</span>
                </>
              )}
              {preferences.topicsToAvoid.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Avoiding: {preferences.topicsToAvoid.join(', ')}</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPrefsExpanded((open) => !open)}
            className="text-xs font-medium text-amber-400 hover:text-amber-300 flex items-center gap-1 self-start lg:self-center whitespace-nowrap shrink-0 cursor-pointer"
          >
            {prefsExpanded ? (
              <>
                Collapse editor <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                Customize niche &amp; preferences <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>

        {/* Full Editable Niche Profile Form */}
        {prefsExpanded && (
          <form
            onSubmit={handleSavePreferences}
            className="pt-4 mt-3 border-t border-slate-800 space-y-5"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="discover-primary-niche"
                  className="block text-xs font-medium text-slate-200"
                >
                  Primary niche
                </label>
                <input
                  id="discover-primary-niche"
                  type="text"
                  required
                  value={formNiche}
                  onChange={(e) => setFormNiche(e.target.value)}
                  placeholder="e.g. Personal Finance, Home Espresso, SaaS Engineering"
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-audience"
                  className="block text-xs font-medium text-slate-200"
                >
                  Intended audience
                </label>
                <input
                  id="discover-audience"
                  type="text"
                  required
                  value={formAudience}
                  onChange={(e) => setFormAudience(e.target.value)}
                  placeholder="e.g. Young adults starting their first budget"
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-tone"
                  className="block text-xs font-medium text-slate-200"
                >
                  Preferred tone
                </label>
                <input
                  id="discover-tone"
                  type="text"
                  value={formTone}
                  onChange={(e) => setFormTone(e.target.value)}
                  placeholder="e.g. Clear explanations without hype"
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-region"
                  className="block text-xs font-medium text-slate-200"
                >
                  Target country / region
                </label>
                <select
                  id="discover-region"
                  value={formRegion}
                  onChange={(e) => setFormRegion(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                >
                  {DISCOVER_REGION_OPTIONS.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.label} ({r.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-language"
                  className="block text-xs font-medium text-slate-200"
                >
                  Language
                </label>
                <select
                  id="discover-language"
                  value={formLanguage}
                  onChange={(e) => setFormLanguage(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                >
                  {DISCOVER_LANGUAGE_OPTIONS.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label} ({l.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-goal"
                  className="block text-xs font-medium text-slate-200"
                >
                  Content goal
                </label>
                <select
                  id="discover-goal"
                  value={formGoal}
                  onChange={(e) => setFormGoal(e.target.value as DiscoverContentGoal)}
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                >
                  {DISCOVER_CONTENT_GOALS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label} — {g.description}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-short-duration"
                  className="block text-xs font-medium text-slate-200"
                >
                  Short-form duration preference
                </label>
                <select
                  id="discover-short-duration"
                  value={formShortSec}
                  onChange={(e) => setFormShortSec(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                >
                  {DISCOVER_SHORT_DURATIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {formatDurationLabel(sec)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="discover-long-duration"
                  className="block text-xs font-medium text-slate-200"
                >
                  Long-form duration preference
                </label>
                <select
                  id="discover-long-duration"
                  value={formLongSec}
                  onChange={(e) => setFormLongSec(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                >
                  {DISCOVER_LONG_DURATIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {formatDurationLabel(sec)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Preferred Platforms */}
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-slate-200">Preferred platforms</legend>
              <div className="flex flex-wrap gap-2">
                {DISCOVER_PLATFORM_OPTIONS.map((platform) => {
                  const selected = formPlatforms.includes(platform);
                  return (
                    <button
                      key={platform}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleTogglePlatform(platform)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selected
                          ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                          : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {platform}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {/* Subniches (up to 5) & Topics to Avoid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label
                  htmlFor="discover-add-subniche"
                  className="block text-xs font-medium text-slate-200"
                >
                  Optional subniches ({formSubniches.length}/5)
                </label>
                <div className="flex gap-2">
                  <input
                    id="discover-add-subniche"
                    type="text"
                    value={newSubnicheInput}
                    onChange={(e) => setNewSubnicheInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddSubniche();
                      }
                    }}
                    disabled={formSubniches.length >= 5}
                    placeholder="Add a subniche (e.g. Index Investing)"
                    className="flex-1 px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={handleAddSubniche}
                    disabled={formSubniches.length >= 5 || !newSubnicheInput.trim()}
                    className="px-3 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 disabled:opacity-50 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add
                  </button>
                </div>
                {formSubniches.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {formSubniches.map((sub) => (
                      <button
                        key={sub}
                        type="button"
                        onClick={() => handleRemoveSubniche(sub)}
                        aria-label={`Remove subniche ${sub}`}
                        className="px-2.5 py-1 text-xs rounded bg-slate-800 text-slate-200 hover:bg-slate-700 flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>{sub}</span>
                        <X className="w-3 h-3 text-slate-400" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="discover-add-avoid"
                  className="block text-xs font-medium text-slate-200"
                >
                  Topics to avoid ({formAvoidTopics.length}/15)
                </label>
                <div className="flex gap-2">
                  <input
                    id="discover-add-avoid"
                    type="text"
                    value={newAvoidInput}
                    onChange={(e) => setNewAvoidInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAvoidTopic();
                      }
                    }}
                    placeholder="Add topic to exclude (e.g. Day trading)"
                    className="flex-1 px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={handleAddAvoidTopic}
                    disabled={!newAvoidInput.trim()}
                    className="px-3 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 disabled:opacity-50 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Exclude
                  </button>
                </div>
                {formAvoidTopics.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {formAvoidTopics.map((topic) => (
                      <button
                        key={topic}
                        type="button"
                        onClick={() => handleRemoveAvoidTopic(topic)}
                        aria-label={`Remove excluded topic ${topic}`}
                        className="px-2.5 py-1 text-xs rounded bg-slate-800 text-slate-300 hover:bg-slate-700 flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>{topic}</span>
                        <X className="w-3 h-3 text-slate-400" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {prefsFormError && (
              <p role="alert" className="text-xs text-rose-400 font-medium">
                {prefsFormError}
              </p>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-800">
              <div className="flex items-start gap-2 text-xs text-slate-400">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Your preferences, feedback signals, and saved ideas stay private to your account.
                  Public YouTube cache entries are shared without private profile fields and purged
                  within 14 days.
                </span>
              </div>
              <button
                type="button"
                disabled={resettingFeedback}
                onClick={() => void handleResetFeedbackSignals()}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {resettingFeedback ? 'Resetting signals...' : 'Reset feedback signals'}
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-800">
              <div className="space-y-1.5">
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoGenerateOnSave}
                    onChange={(e) => setAutoGenerateOnSave(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-950 text-amber-500 focus:ring-amber-500"
                  />
                  <span>
                    Refresh trend evidence &amp; generate fresh AI ideas automatically on save
                  </span>
                </label>
                <p className="text-xs text-slate-400">
                  Changing your niche profile invalidates incompatible pending suggestions without
                  deleting your Saved ideas.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    syncFormFromPreferences(preferences);
                    setPrefsFormError(null);
                    setPrefsExpanded(false);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPrefs || generatingFormat !== null}
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {savingPrefs ? 'Saving & generating...' : 'Save Niche Profile'}
                </button>
              </div>
            </div>
          </form>
        )}
      </section>

      {/* Tabs + Multi-Facet Filter Bar */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* 3 Primary Tabs: Short-form | Long-form | Saved ideas (WAI-ARIA Keyboard Navigable) */}
          <div
            role="tablist"
            aria-label="Discover Ideas views"
            onKeyDown={handleTabListKeyDown}
            className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800 self-start max-w-full"
          >
            <button
              ref={(el) => {
                tabButtonRefs.current.short_form = el;
              }}
              id="discover-tab-short_form"
              type="button"
              role="tab"
              aria-selected={activeTab === 'short_form'}
              aria-controls="discover-tabpanel"
              tabIndex={activeTab === 'short_form' ? 0 : -1}
              onClick={() => setActiveTab('short_form')}
              className={`px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                activeTab === 'short_form'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Short-form{' '}
              <span className="font-mono tabular-nums ml-1 opacity-80">
                ({shortFormProposals.length})
              </span>
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.long_form = el;
              }}
              id="discover-tab-long_form"
              type="button"
              role="tab"
              aria-selected={activeTab === 'long_form'}
              aria-controls="discover-tabpanel"
              tabIndex={activeTab === 'long_form' ? 0 : -1}
              onClick={() => setActiveTab('long_form')}
              className={`px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                activeTab === 'long_form'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Long-form{' '}
              <span className="font-mono tabular-nums ml-1 opacity-80">
                ({longFormProposals.length})
              </span>
            </button>
            <button
              ref={(el) => {
                tabButtonRefs.current.saved = el;
              }}
              id="discover-tab-saved"
              type="button"
              role="tab"
              aria-selected={activeTab === 'saved'}
              aria-controls="discover-tabpanel"
              tabIndex={activeTab === 'saved' ? 0 : -1}
              onClick={() => setActiveTab('saved')}
              className={`px-2.5 sm:px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                activeTab === 'saved'
                  ? 'bg-amber-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Saved ideas{' '}
              <span className="font-mono tabular-nums ml-1 opacity-80">
                ({savedIdeas.length})
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {activeTab !== 'saved' && (
              <button
                type="button"
                disabled={generatingFormat !== null}
                onClick={() =>
                  void handleGenerateNewIdeas(
                    activeTab === 'long_form' ? 'long_form' : 'short_form'
                  )
                }
                className="px-3.5 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Sparkles
                  className={`w-3.5 h-3.5 ${generatingFormat !== null ? 'animate-pulse' : ''}`}
                />
                {generatingFormat === activeTab
                  ? 'Synthesizing via Ollama...'
                  : activeTab === 'long_form'
                  ? 'New long-form ideas'
                  : 'New short-form ideas'}
              </button>
            )}

            <div className="flex items-center gap-2.5 text-xs text-slate-400 font-mono tabular-nums">
              <span>Showing {activeCards.length}</span>
              <span aria-hidden="true">·</span>
              <span>Dismissed {dismissedCount}</span>
            </div>
          </div>
        </div>

        {/* Batch Provenance Line (Distinguishes Cached Evidence vs. Fresh Evidence vs. Demo Content) */}
        {activeTab !== 'saved' && (() => {
          const activeBatch =
            activeTab === 'long_form' ? latestBatches.longForm : latestBatches.shortForm;
          const genMatch =
            lastGenerationInfo && lastGenerationInfo.formatType === activeTab
              ? lastGenerationInfo
              : null;
          if (!activeBatch && !genMatch) return null;
          const basis = genMatch?.evidenceBasisMode || activeBatch?.evidenceFreshnessLabel || 'demo_content';
          const basisText =
            basis === 'fresh_evidence'
              ? 'Based on newly retrieved YouTube evidence'
              : basis === 'cached_evidence'
              ? 'Based on cached YouTube evidence (click "Update trend data" above to re-check YouTube)'
              : basis === 'stale_evidence'
              ? 'Based on stale cached YouTube evidence'
              : basis === 'no_evidence_niche_inspiration'
              ? 'Generated from your niche profile without live trend evidence (Niche inspiration)'
              : 'Starter demo content (click "New ideas" to synthesize personalized angles via Ollama Cloud)';
          return (
            <div className="px-3.5 py-2 rounded-md border border-slate-800/80 bg-slate-950/60 text-[11px] text-slate-400 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-slate-200 font-medium">Current batch:</strong> {basisText}
                </span>
                <span className="font-mono tabular-nums text-slate-500">
                  {genMatch
                    ? `Model: ${genMatch.modelUsed} · Saved preserved (${genMatch.preservedSavedCount})`
                    : activeBatch?.isDemo
                    ? 'Demo batch · 0 media credits used'
                    : 'Ollama Cloud batch · 0 media credits used'}
                </span>
              </div>
              {genMatch?.trendExhausted && genMatch.trendExhaustionNotice && (
                <p className="text-amber-300/90 leading-snug">{genMatch.trendExhaustionNotice}</p>
              )}
            </div>
          );
        })()}

        {/* 5 Filter Controls */}
        <div
          aria-label="Filter discovery ideas"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5"
        >
          <div>
            <label htmlFor="filter-niche" className="sr-only">
              Filter by niche
            </label>
            <select
              id="filter-niche"
              aria-label="Filter by niche"
              value={filters.niche}
              onChange={(e) => setFilters((f) => ({ ...f, niche: e.target.value }))}
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
            >
              <option value="all">All niches</option>
              {availableNiches.map((n) => (
                <option key={n} value={n}>
                  Niche: {n}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-duration" className="sr-only">
              Filter by duration
            </label>
            <select
              id="filter-duration"
              aria-label="Filter by duration"
              value={filters.duration}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  duration: e.target.value as DiscoverFiltersState['duration'],
                }))
              }
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
            >
              <option value="all">All durations</option>
              <option value="under_60">Under 60s</option>
              <option value="60_to_180">1m – 3m</option>
              <option value="over_180">Over 3m (Long-form)</option>
            </select>
          </div>

          <div>
            <label htmlFor="filter-region-language" className="sr-only">
              Filter by region and language
            </label>
            <select
              id="filter-region-language"
              aria-label="Filter by region and language"
              value={filters.regionLanguage}
              onChange={(e) => setFilters((f) => ({ ...f, regionLanguage: e.target.value }))}
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
            >
              <option value="all">All regions / languages</option>
              {availableRegionLanguages.map((rl) => {
                const [reg, lang] = rl.split('/');
                return (
                  <option key={rl} value={rl}>
                    {getRegionLabel(reg)} / {getLanguageLabel(lang)}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label htmlFor="filter-goal" className="sr-only">
              Filter by content goal
            </label>
            <select
              id="filter-goal"
              aria-label="Filter by content goal"
              value={filters.contentGoal}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  contentGoal: e.target.value as DiscoverFiltersState['contentGoal'],
                }))
              }
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
            >
              <option value="all">All content goals</option>
              {DISCOVER_CONTENT_GOALS.map((g) => (
                <option key={g.value} value={g.value}>
                  Goal: {g.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-evidence" className="sr-only">
              Filter by evidence type
            </label>
            <select
              id="filter-evidence"
              aria-label="Filter by evidence type"
              value={filters.evidenceType}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  evidenceType: e.target.value as DiscoverFiltersState['evidenceType'],
                }))
              }
              className="w-full px-3 py-2 text-xs rounded-md bg-slate-900 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
            >
              <option value="all">All evidence types</option>
              {(Object.keys(DISCOVER_EVIDENCE_LABELS) as DiscoverEvidenceStatus[]).map((key) => (
                <option key={key} value={key}>
                  {DISCOVER_EVIDENCE_LABELS[key].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {hasActiveFilters && (
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Filters active — showing matching cards only.</span>
            <button
              type="button"
              onClick={resetFilters}
              className="text-amber-400 hover:text-amber-300 underline cursor-pointer"
            >
              Reset filters
            </button>
          </div>
        )}
      </div>

      {/* Loading State */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5" aria-busy="true">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="rounded-lg border border-slate-800 bg-slate-900/50 p-5 space-y-3 animate-pulse"
            >
              <div className="h-3 w-48 bg-slate-800 rounded" />
              <div className="h-5 w-3/4 bg-slate-800 rounded" />
              <div className="h-12 w-full bg-slate-800/70 rounded" />
              <div className="h-20 w-full bg-slate-800/50 rounded" />
            </div>
          ))}
        </div>
      ) : activeCards.length === 0 ? (
        /* Empty States */
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-10 text-center space-y-3">
          <Compass className="w-8 h-8 text-slate-500 mx-auto" />
          {activeTab === 'saved' && rawActiveTabCount === 0 ? (
            <>
              <h2 className="text-base font-semibold text-white">No saved ideas yet</h2>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                Bookmark any short-form or long-form card with the Save button. Saved ideas stay
                private to your workspace and are preserved even when you change your niche profile.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('short_form')}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                Browse Short-form ideas
              </button>
            </>
          ) : hasActiveFilters && rawActiveTabCount > 0 ? (
            <>
              <h2 className="text-base font-semibold text-white">No ideas match your filters</h2>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                There are {rawActiveTabCount} card{rawActiveTabCount === 1 ? '' : 's'} in this tab,
                but none match the current filter combination.
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                Reset filters
              </button>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-white">
                No active ideas left in this tab
              </h2>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Generate fresh personalized angles for &ldquo;{preferences.primaryNiche}&rdquo; or
                restore starter demo cards while keeping all of your Saved ideas intact.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={generatingFormat !== null}
                  onClick={() =>
                    void handleGenerateNewIdeas(
                      activeTab === 'long_form' ? 'long_form' : 'short_form'
                    )
                  }
                  className="px-4 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  New ideas
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void runCardAction('restore_demo_batch', {
                      formatType: activeTab === 'long_form' ? 'long_form' : 'short_form',
                    })
                  }
                  className="px-4 py-2 text-xs font-medium rounded-md border border-slate-700 text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Load demo batch
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        /* Idea Card Grid */
        <div
          id="discover-tabpanel"
          role="tabpanel"
          aria-labelledby={`discover-tab-${activeTab}`}
          className="grid grid-cols-1 lg:grid-cols-2 gap-5"
        >
          {activeCards.map((idea) => {
            const isEditing = editingPromptIdeaId === idea.id;
            const isOutlineOpen = expandedOutlines[idea.id] ?? true;
            const isMatchOpen = expandedMatchScores[idea.id] ?? false;
            const isBusy = busyIdeaId === idea.id;
            const evidenceMeta =
              DISCOVER_EVIDENCE_LABELS[idea.evidenceStatus] ||
              DISCOVER_EVIDENCE_LABELS.demo_content;
            const matchBreakdown = computeDiscoverIdeaMatchScore(idea, preferences);

            return (
              <article
                key={idea.id}
                data-testid={`discover-card-${idea.id}`}
                className="rounded-lg border border-slate-800 bg-slate-900/60 p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3.5">
                  {/* Unboxed Metadata Kicker (Zero-Pill Discipline) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-amber-400">
                        {idea.isDemo ? 'Demo content' : evidenceMeta.label}
                      </span>
                      {idea.linkedProjectId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-emerald-400">
                            Used in Project #{idea.linkedProjectId}
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-200">
                        {formatDurationLabel(idea.suggestedDurationSec)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{idea.niche}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getContentGoalLabel(idea.contentGoal)}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono tabular-nums text-slate-500">
                      <button
                        type="button"
                        aria-expanded={isMatchOpen}
                        aria-label={`Explain idea-match score ${matchBreakdown.score} out of 100 for ${idea.title}`}
                        onClick={() =>
                          setExpandedMatchScores((prev) => ({
                            ...prev,
                            [idea.id]: !isMatchOpen,
                          }))
                        }
                        className="inline-flex items-center gap-1 text-slate-300 hover:text-amber-300 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded"
                      >
                        <Info className="w-3 h-3 text-amber-400" />
                        <span>Idea-match {matchBreakdown.score}/100</span>
                      </button>
                      <span aria-hidden="true">·</span>
                      <span>
                        {idea.evidenceCheckedAt
                          ? `Checked ${new Date(idea.evidenceCheckedAt).toLocaleString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : 'Checked: Not connected'}
                      </span>
                    </div>
                  </div>

                  {/* Transparent Idea-Match Score Breakdown (Never a "viral score") */}
                  {isMatchOpen && (
                    <div
                      role="region"
                      aria-label={`Idea-match score breakdown for ${idea.title}`}
                      className="rounded-md border border-slate-800 bg-slate-950/80 p-3 space-y-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2 text-slate-200 font-medium">
                        <span>
                          Idea-match score: {matchBreakdown.score}/100 ({matchBreakdown.label})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedMatchScores((prev) => ({ ...prev, [idea.id]: false }))
                          }
                          className="text-slate-400 hover:text-white underline cursor-pointer"
                        >
                          Hide
                        </button>
                      </div>
                      <ul className="space-y-1.5 text-slate-400">
                        {matchBreakdown.components.map((comp) => (
                          <li key={comp.key} className="flex items-start justify-between gap-3">
                            <span>
                              <strong className="text-slate-200 font-medium">{comp.label}:</strong>{' '}
                              {comp.explanation}
                            </span>
                            <span className="font-mono tabular-nums text-slate-300 shrink-0">
                              {comp.points}/{comp.maxPoints}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <p className="text-amber-300/90 pt-1.5 border-t border-slate-800/80 leading-snug">
                        {matchBreakdown.limitationNote}
                      </p>
                    </div>
                  )}

                  {/* Title */}
                  <h2 className="text-base font-semibold text-white leading-snug">{idea.title}</h2>

                  {/* Opening Hook, Angle, Audience Fit */}
                  <dl className="space-y-2.5 text-xs">
                    <div>
                      <dt className="text-slate-400 font-medium">Opening hook</dt>
                      <dd className="text-slate-100 mt-0.5 leading-relaxed">
                        &ldquo;{idea.openingHook}&rdquo;
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400 font-medium">Original angle</dt>
                      <dd className="text-slate-300 mt-0.5 leading-relaxed">
                        {idea.originalAngle}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400 font-medium">Why it fits your niche</dt>
                      <dd className="text-slate-300 mt-0.5 leading-relaxed">{idea.audienceFit}</dd>
                    </div>
                  </dl>

                  {/* Editable Video-Generation Prompt */}
                  <div className="pt-3 border-t border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-300">
                        Video-generation prompt
                      </span>
                      {!isEditing && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPromptIdeaId(idea.id);
                            setPromptDraftText(idea.videoPrompt);
                          }}
                          aria-label={`Edit prompt for ${idea.title}`}
                          className="text-xs text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit prompt
                        </button>
                      )}
                    </div>

                    {isEditing ? (
                      <div className="space-y-2">
                        <label htmlFor={`prompt-editor-${idea.id}`} className="sr-only">
                          Edit video generation prompt for {idea.title}
                        </label>
                        <textarea
                          id={`prompt-editor-${idea.id}`}
                          rows={4}
                          value={promptDraftText}
                          onChange={(e) => setPromptDraftText(e.target.value)}
                          className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-amber-500/60 text-slate-100 focus:outline-none focus:border-amber-400 leading-relaxed"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingPromptIdeaId(null)}
                            className="px-3 py-1.5 text-xs rounded border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void runCardAction('edit_prompt', {
                                idea,
                                videoPrompt: promptDraftText,
                              })
                            }
                            className="px-3 py-1.5 text-xs font-semibold rounded bg-amber-500 text-slate-950 hover:bg-amber-400 flex items-center gap-1 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Save prompt
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-300 bg-slate-950/70 border border-slate-800/80 rounded-md p-3 leading-relaxed">
                        {idea.videoPrompt}
                      </p>
                    )}
                  </div>

                  {/* Outline + Long-Form Chapters & Extractable Short Clips */}
                  <div className="pt-3 border-t border-slate-800 space-y-2">
                    <button
                      type="button"
                      aria-expanded={isOutlineOpen}
                      onClick={() =>
                        setExpandedOutlines((prev) => ({
                          ...prev,
                          [idea.id]: !isOutlineOpen,
                        }))
                      }
                      className="w-full flex items-center justify-between text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
                    >
                      <span>
                        {idea.longFormMeta
                          ? `Outline, ${idea.longFormMeta.chapters.length} chapters & ${idea.longFormMeta.extractableShortClips.length} short clip ideas`
                          : `Outline (${idea.outline.length} beats)`}
                      </span>
                      {isOutlineOpen ? (
                        <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                      )}
                    </button>

                    {isOutlineOpen && (
                      <div className="space-y-3 pt-1">
                        <ul className="space-y-1.5 text-xs text-slate-300 list-disc pl-4">
                          {idea.outline.map((beat, idx) => (
                            <li key={idx} className="leading-relaxed">
                              {beat}
                            </li>
                          ))}
                        </ul>

                        {idea.longFormMeta && (
                          <div className="space-y-2.5 pt-2 border-t border-slate-800/80 text-xs">
                            <div>
                              <span className="font-medium text-slate-200">
                                Chapter breakdown:{' '}
                              </span>
                              <ul className="mt-1 space-y-1 text-slate-400">
                                {idea.longFormMeta.chapters.map((ch, idx) => (
                                  <li
                                    key={idx}
                                    className="flex items-baseline justify-between gap-2"
                                  >
                                    <span>
                                      <strong className="text-slate-200 font-medium">
                                        {ch.title}
                                      </strong>{' '}
                                      — {ch.summary}
                                    </span>
                                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                                      {formatDurationLabel(ch.estimatedSec)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>

                            {idea.longFormMeta.extractableShortClips.length > 0 && (
                              <div>
                                <span className="font-medium text-slate-200">
                                  Possible short clips to extract later:
                                </span>
                                <ul className="mt-1.5 space-y-2 text-slate-400">
                                  {idea.longFormMeta.extractableShortClips.map((clip, idx) => (
                                    <li
                                      key={idx}
                                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-slate-800/80 bg-slate-950/60 px-2.5 py-2"
                                    >
                                      <div className="leading-snug">
                                        <span className="text-slate-200 font-medium">
                                          {clip.title}
                                        </span>{' '}
                                        (
                                        <span className="font-mono tabular-nums text-[11px]">
                                          {formatDurationLabel(clip.durationSec)}
                                        </span>
                                        ) — &ldquo;{clip.hook}&rdquo;
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const clipHandoff =
                                            buildShortClipHandoffFromLongFormProposal(idea, idx);
                                          if (clipHandoff) {
                                            onSendIdeaToCreateVideo(clipHandoff);
                                          }
                                        }}
                                        aria-label={`Create short clip from ${clip.title}`}
                                        className="px-2.5 py-1 text-[11px] font-medium rounded border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 transition-colors inline-flex items-center gap-1 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
                                      >
                                        <Scissors className="w-3 h-3" />
                                        Create short clip
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}

                            <p className="text-[11px] text-slate-400">
                              {idea.longFormMeta.pipelineCapabilityNote}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Honest Evidence Status Line */}
                  <div className="pt-2 border-t border-slate-800/70 text-[11px] text-slate-400 leading-snug">
                    <span className="text-slate-300 font-medium">Evidence basis: </span>
                    {idea.evidenceNote}
                  </div>
                </div>

                {/* Card Action Bar */}
                <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSendIdeaToCreateVideo(buildCreateHandoffFromProposal(idea))}
                    aria-label={`Create video from ${idea.title}`}
                    className="px-3.5 py-2 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Clapperboard className="w-3.5 h-3.5" />
                    {idea.linkedProjectId ? 'Create another video' : 'Create video'}
                  </button>

                  {idea.linkedProjectId && onOpenLinkedProject && (
                    <button
                      type="button"
                      onClick={() => onOpenLinkedProject(idea.linkedProjectId!)}
                      className="px-3 py-2 text-xs font-medium rounded-md border border-emerald-600/60 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-900/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Open project #{idea.linkedProjectId}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runCardAction(idea.isSaved ? 'unsave' : 'save', { idea })
                    }
                    aria-label={
                      idea.isSaved
                        ? `Saved — remove ${idea.title} from saved ideas`
                        : `Save ${idea.title}`
                    }
                    className={`px-3 py-2 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                      idea.isSaved
                        ? 'border-amber-500/60 bg-amber-500/15 text-amber-300 hover:bg-amber-500/20'
                        : 'border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    {idea.isSaved ? (
                      <>
                        <BookmarkCheck className="w-3.5 h-3.5" />
                        Saved
                      </>
                    ) : (
                      <>
                        <Bookmark className="w-3.5 h-3.5" />
                        Save
                      </>
                    )}
                  </button>

                  {activeTab !== 'saved' && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runCardAction('more_like_this', { idea })}
                        aria-label={`More like this: ${idea.title}`}
                        className="px-3 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ThumbsUp className="w-3.5 h-3.5" />
                        More like this
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void runCardAction('replace', { idea })}
                        aria-label={`Replace this idea: ${idea.title}`}
                        className="px-3 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Replace this idea
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runCardAction('dismiss', {
                            idea,
                            feedbackType: 'not_interested',
                          })
                        }
                        aria-label={`Not interested in ${idea.title}`}
                        className="px-3 py-2 text-xs font-medium rounded-md border border-slate-800 text-slate-400 hover:border-rose-800/70 hover:text-rose-300 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <ThumbsDown className="w-3.5 h-3.5" />
                        Not interested
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void runCardAction('dismiss', {
                            idea,
                            feedbackType: 'already_covered',
                            topicNote: idea.title,
                          })
                        }
                        aria-label={`Already covered ${idea.title}`}
                        className="px-2.5 py-2 text-xs font-medium rounded-md border border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Already covered
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
