'use client';

import React, { useState } from 'react';
import type { OpsTab, StudioOperationsPanelProps } from './operations/types.ts';
import { TABS } from './operations/types.ts';
import { secondaryButton } from './operations/ui.ts';
import { useStudioOperations } from './operations/useStudioOperations.ts';
import PipelineTab from './operations/PipelineTab.tsx';
import VersionsTab from './operations/VersionsTab.tsx';
import PreflightTab from './operations/PreflightTab.tsx';
import ReviewsTab from './operations/ReviewsTab.tsx';
import CreativeTab from './operations/CreativeTab.tsx';
import ProvidersTab from './operations/ProvidersTab.tsx';
import ExportPresetsTab from './operations/ExportPresetsTab.tsx';
import ObservabilityTab from './operations/ObservabilityTab.tsx';

export default function StudioOperationsPanel({
  idToken,
  activeProjectId,
  activeProjectTitle,
  onRefreshWorkspace,
  onShowBanner,
}: StudioOperationsPanelProps) {
  const [activeTab, setActiveTab] = useState<OpsTab>('pipeline');
  const ops = useStudioOperations({
    idToken,
    activeProjectId,
    activeTab,
    onRefreshWorkspace,
    onShowBanner,
  });

  return (
    <div className="space-y-5">
      <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-lg font-bold text-white">Production Operations Center</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {activeProjectTitle || 'Select a project'} · pipeline control, versions, preflight,
              reviews, creative presets, provider transparency, export packaging, and observability.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (activeTab === 'pipeline') void ops.loadPipeline();
              else if (activeTab === 'versions') void ops.loadVersions();
              else if (activeTab === 'preflight') void ops.loadPreflight();
              else if (activeTab === 'reviews') void ops.loadReviews();
              else if (activeTab === 'creative') void ops.loadCreative();
              else if (activeTab === 'providers') void ops.loadTransparency();
              else if (activeTab === 'export_presets') void ops.loadPresets();
              else void ops.loadObservability();
            }}
            className={secondaryButton}
          >
            {ops.loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-[11px] font-semibold rounded border transition-colors ${
                activeTab === tab.id
                  ? 'bg-amber-500 text-slate-950 border-amber-500'
                  : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-600'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {ops.localError && (
          <div className="px-3 py-2 rounded border border-rose-800 bg-rose-950/50 text-xs text-rose-200">
            {ops.localError}
          </div>
        )}
      </div>

      {activeTab === 'pipeline' && (
        <PipelineTab
          activeProjectId={activeProjectId}
          loading={ops.loading}
          pipeline={ops.pipeline}
          onAction={ops.handlePipelineAction}
        />
      )}

      {activeTab === 'versions' && (
        <VersionsTab
          versions={ops.versions}
          versionLabel={ops.versionLabel}
          onVersionLabelChange={ops.setVersionLabel}
          baseVersionId={ops.baseVersionId}
          onBaseVersionChange={ops.setBaseVersionId}
          targetVersionId={ops.targetVersionId}
          onTargetVersionChange={ops.setTargetVersionId}
          comparison={ops.comparison}
          onCreate={ops.handleCreateVersion}
          onCompare={ops.handleCompareVersions}
          onRestore={ops.handleRestoreVersion}
        />
      )}

      {activeTab === 'preflight' && (
        <PreflightTab
          loading={ops.loading}
          preflight={ops.preflight}
          onRun={ops.loadPreflight}
        />
      )}

      {activeTab === 'reviews' && (
        <ReviewsTab
          reviews={ops.reviews}
          reviewTargetType={ops.reviewTargetType}
          onReviewTargetTypeChange={ops.setReviewTargetType}
          reviewTargetId={ops.reviewTargetId}
          onReviewTargetIdChange={ops.setReviewTargetId}
          reviewNote={ops.reviewNote}
          onReviewNoteChange={ops.setReviewNote}
          selectedReviewItemId={ops.selectedReviewItemId}
          onSelectedReviewItemChange={ops.setSelectedReviewItemId}
          commentBody={ops.commentBody}
          onCommentBodyChange={ops.setCommentBody}
          decisionNote={ops.decisionNote}
          onDecisionNoteChange={ops.setDecisionNote}
          onSubmit={ops.handleSubmitReview}
          onDecision={ops.handleDecision}
          onComment={ops.handleComment}
        />
      )}

      {activeTab === 'creative' && (
        <CreativeTab
          creative={ops.creative}
          continuity={ops.continuity}
          brandKitName={ops.brandKitName}
          onBrandKitNameChange={ops.setBrandKitName}
          brandName={ops.brandName}
          onBrandNameChange={ops.setBrandName}
          watermarkText={ops.watermarkText}
          onWatermarkTextChange={ops.setWatermarkText}
          styleName={ops.styleName}
          onStyleNameChange={ops.setStyleName}
          stylePrompt={ops.stylePrompt}
          onStylePromptChange={ops.setStylePrompt}
          voicePresetName={ops.voicePresetName}
          onVoicePresetNameChange={ops.setVoicePresetName}
          voiceName={ops.voiceName}
          onVoiceNameChange={ops.setVoiceName}
          voiceStylePrompt={ops.voiceStylePrompt}
          onVoiceStylePromptChange={ops.setVoiceStylePrompt}
          onSaveBrandKit={ops.handleSaveBrandKit}
          onSaveStyle={ops.handleSaveStyle}
          onSaveVoice={ops.handleSaveVoice}
          onContinuity={ops.handleContinuity}
          onDeleteItem={ops.handleDeleteCreativeItem}
        />
      )}

      {activeTab === 'providers' && <ProvidersTab transparency={ops.transparency} />}

      {activeTab === 'export_presets' && (
        <ExportPresetsTab
          presets={ops.presets}
          selectedPresetId={ops.selectedPresetId}
          onSelectedPresetChange={ops.setSelectedPresetId}
          exportPackage={ops.exportPackage}
          onBuild={ops.handleBuildExportPackage}
        />
      )}

      {activeTab === 'observability' && (
        <ObservabilityTab
          loading={ops.loading}
          observability={ops.observability}
          onRefresh={ops.loadObservability}
        />
      )}
    </div>
  );
}
