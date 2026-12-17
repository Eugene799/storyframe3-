'use client';

import type { ReviewWorkflowData } from './types.ts';
import { inputClass, primaryButton, secondaryButton, statusTone } from './ui.ts';

interface ReviewsTabProps {
  reviews: ReviewWorkflowData | null;
  reviewTargetType: 'script' | 'scene' | 'final_cut';
  onReviewTargetTypeChange: (value: 'script' | 'scene' | 'final_cut') => void;
  reviewTargetId: string;
  onReviewTargetIdChange: (value: string) => void;
  reviewNote: string;
  onReviewNoteChange: (value: string) => void;
  selectedReviewItemId: number | null;
  onSelectedReviewItemChange: (value: number | null) => void;
  commentBody: string;
  onCommentBodyChange: (value: string) => void;
  decisionNote: string;
  onDecisionNoteChange: (value: string) => void;
  onSubmit: () => Promise<void>;
  onDecision: (action: 'approve' | 'request_changes' | 'reject') => Promise<void>;
  onComment: () => Promise<void>;
}

export default function ReviewsTab({
  reviews,
  reviewTargetType,
  onReviewTargetTypeChange,
  reviewTargetId,
  onReviewTargetIdChange,
  reviewNote,
  onReviewNoteChange,
  selectedReviewItemId,
  onSelectedReviewItemChange,
  commentBody,
  onCommentBodyChange,
  decisionNote,
  onDecisionNoteChange,
  onSubmit,
  onDecision,
  onComment,
}: ReviewsTabProps) {
  return (
    <div className="border border-slate-800 bg-slate-900/70 rounded-lg p-5 space-y-4">
      <h3 className="text-sm font-bold text-white">Review &amp; Approval Workflow</h3>
      <p className="text-[11px] text-slate-400">
        Submit scripts, scenes, and final cuts for review. Approve, request changes, add
        comments, and keep an audit trail.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        <select
          className={inputClass}
          value={reviewTargetType}
          onChange={(e) => onReviewTargetTypeChange(e.target.value as 'script' | 'scene' | 'final_cut')}
        >
          <option value="final_cut">Final cut</option>
          <option value="scene">Scene</option>
          <option value="script">Script</option>
        </select>
        <input
          className={inputClass}
          type="number"
          min={1}
          disabled={reviewTargetType === 'final_cut'}
          placeholder="Scene or script ID"
          value={reviewTargetId}
          onChange={(e) => onReviewTargetIdChange(e.target.value)}
        />
        <input
          className={inputClass}
          placeholder="Submission note (optional)"
          value={reviewNote}
          onChange={(e) => onReviewNoteChange(e.target.value)}
        />
        <button type="button" className={primaryButton} onClick={() => void onSubmit()}>
          Submit for review
        </button>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-300">Review items</div>
          {(reviews?.reviewItems || []).length === 0 && (
            <p className="text-xs text-slate-400">No review items yet.</p>
          )}
          {(reviews?.reviewItems || []).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectedReviewItemChange(item.id)}
              className={`w-full text-left p-3 rounded border bg-slate-950 ${
                selectedReviewItemId === item.id ? 'border-amber-500' : 'border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">
                  {item.targetType}
                  {item.targetId ? ` #${item.targetId}` : ''}
                </span>
                <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusTone(item.status)}`}>
                  {item.status}
                </span>
              </div>
              {item.decisionNote && (
                <div className="text-[11px] text-slate-400 mt-1">{item.decisionNote}</div>
              )}
            </button>
          ))}
          <div className="pt-2 space-y-2">
            <input
              className={inputClass}
              placeholder="Decision note (required for changes/reject)"
              value={decisionNote}
              onChange={(e) => onDecisionNoteChange(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primaryButton} onClick={() => void onDecision('approve')}>
                Approve
              </button>
              <button type="button" className={secondaryButton} onClick={() => void onDecision('request_changes')}>
                Request changes
              </button>
              <button type="button" className={secondaryButton} onClick={() => void onDecision('reject')}>
                Reject
              </button>
            </div>
          </div>
        </div>
        <div className="space-y-3">
          <div className="text-xs font-semibold text-slate-300">Comments</div>
          <div className="space-y-1 max-h-48 overflow-auto">
            {(reviews?.comments || []).length === 0 && (
              <p className="text-xs text-slate-400">No comments yet.</p>
            )}
            {(reviews?.comments || []).map((comment) => (
              <div key={comment.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[11px] text-slate-300">
                {comment.body}
                <div className="text-[10px] text-slate-500 mt-1">
                  {new Date(comment.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
          <textarea
            className={`${inputClass} h-20`}
            placeholder="Add a comment to the selected review item..."
            value={commentBody}
            onChange={(e) => onCommentBodyChange(e.target.value)}
          />
          <button type="button" className={secondaryButton} onClick={() => void onComment()}>
            Add comment
          </button>
          <div className="text-xs font-semibold text-slate-300 pt-2">Audit trail</div>
          <div className="space-y-1 max-h-48 overflow-auto">
            {(reviews?.auditTrail || []).map((event) => (
              <div key={event.id} className="p-2 rounded border border-slate-800 bg-slate-950 text-[10px] text-slate-400">
                <span className="text-slate-200 font-semibold">{event.action}</span> ·{' '}
                {event.targetType}
                {event.targetId ? ` #${event.targetId}` : ''}
                {event.fromStatus ? ` · ${event.fromStatus} -> ${event.toStatus}` : ''} ·{' '}
                {new Date(event.createdAt).toLocaleString()}
                {event.note && <div className="text-slate-300 mt-0.5">{event.note}</div>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
