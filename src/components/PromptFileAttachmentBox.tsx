'use client';

import React, { useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Paperclip,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  countAttachmentWords,
  ExtractedJsonProjectOverrides,
  formatAttachmentBytes,
  hasApplicableFormOverrides,
  MAX_PROMPT_ATTACHMENTS,
  MAX_PROMPT_ATTACHMENT_BYTES,
  parsePromptFileContent,
  PROMPT_FILE_ACCEPT_ATTR,
  PromptFileAttachment,
  PromptFileFormat,
  summarizeJsonOverrides,
} from '@/src/lib/prompt-file-attachments.ts';

interface PromptFileAttachmentBoxProps {
  id: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  placeholder: string;
  rows?: number;
  attachments: PromptFileAttachment[];
  onAttachmentsChange: (next: PromptFileAttachment[]) => void;
  onApplyJsonOverrides?: (overrides: ExtractedJsonProjectOverrides, fileName: string) => void;
  helperTip?: string | null;
  disabled?: boolean;
}

function FileFormatIcon({ format }: { format: PromptFileFormat }) {
  if (format === 'json') {
    return <FileJson className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />;
  }
  if (format === 'csv') {
    return <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />;
  }
  if (format === 'yaml' || format === 'xml') {
    return <FileCode2 className="w-4 h-4 text-sky-400 shrink-0" aria-hidden="true" />;
  }
  return <FileText className="w-4 h-4 text-slate-300 shrink-0" aria-hidden="true" />;
}

export default function PromptFileAttachmentBox({
  id,
  label,
  value,
  onChange,
  placeholder,
  rows = 5,
  attachments,
  onAttachmentsChange,
  onApplyJsonOverrides,
  helperTip,
  disabled = false,
}: PromptFileAttachmentBoxProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [appliedIds, setAppliedIds] = useState<Record<string, boolean>>({});

  const promptWords = countAttachmentWords(value);
  const attachmentWords = attachments.reduce((sum, item) => sum + item.wordCount, 0);
  const totalWords = promptWords + attachmentWords;

  const processFiles = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;

    setUploadError(null);
    const errors: string[] = [];
    const nextAttachments = [...attachments];

    for (const file of incoming) {
      if (file.size > MAX_PROMPT_ATTACHMENT_BYTES) {
        errors.push(`${file.name} exceeds the ${formatAttachmentBytes(MAX_PROMPT_ATTACHMENT_BYTES)} per-file limit.`);
        continue;
      }

      if (nextAttachments.length >= MAX_PROMPT_ATTACHMENTS) {
        errors.push(`Maximum of ${MAX_PROMPT_ATTACHMENTS} attached files reached.`);
        break;
      }

      try {
        const content = await file.text();
        const parsed = parsePromptFileContent({
          name: file.name,
          content,
          sizeBytes: file.size,
          mimeType: file.type,
        });

        if (!parsed.ok) {
          errors.push(parsed.error);
          continue;
        }

        // Replace an existing attachment with the same filename so re-uploading updates cleanly
        const existingIdx = nextAttachments.findIndex(
          (item) => item.name.toLowerCase() === parsed.attachment.name.toLowerCase()
        );
        if (existingIdx >= 0) {
          nextAttachments[existingIdx] = parsed.attachment;
        } else {
          nextAttachments.push(parsed.attachment);
        }
      } catch {
        errors.push(`Could not read "${file.name}".`);
      }
    }

    onAttachmentsChange(nextAttachments);
    if (errors.length > 0) {
      setUploadError(errors[0]);
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      await processFiles(e.target.files);
    }
    // Reset input value so selecting the same file again fires onChange
    e.target.value = '';
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (disabled) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processFiles(e.dataTransfer.files);
    }
  };

  const handleRemove = (attachmentId: string) => {
    onAttachmentsChange(attachments.filter((item) => item.id !== attachmentId));
    setUploadError(null);
  };

  const handleInsertIntoPrompt = (attachment: PromptFileAttachment) => {
    const textToInsert = attachment.overrides?.prompt || attachment.extractedText;
    const trimmedExisting = value.trim();
    const nextPrompt = trimmedExisting
      ? `${trimmedExisting}\n\n${textToInsert}`
      : textToInsert;
    onChange(nextPrompt);
  };

  const handleApplyOverrides = (attachment: PromptFileAttachment) => {
    if (!attachment.overrides || !onApplyJsonOverrides) return;
    onApplyJsonOverrides(attachment.overrides, attachment.name);
    setAppliedIds((prev) => ({ ...prev, [attachment.id]: true }));
  };

  return (
    <div className="space-y-2">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-white">
          {label}
        </label>
        <div className="flex items-center gap-3 text-xs">
          <span className="font-mono tabular-nums text-slate-400">
            {totalWords} {totalWords === 1 ? 'word' : 'words'}
            {attachments.length > 0 &&
              ` · ${attachments.length} ${attachments.length === 1 ? 'file' : 'files'}`}
          </span>
          <button
            type="button"
            disabled={disabled || attachments.length >= MAX_PROMPT_ATTACHMENTS}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 hover:border-amber-500/60 text-xs font-medium text-slate-200 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <Paperclip className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
            Attach files
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={PROMPT_FILE_ACCEPT_ATTR}
            onChange={handleFileInputChange}
            className="hidden"
            aria-label={`Upload prompt files for ${label}`}
          />
        </div>
      </div>

      {/* Drop Zone + Textarea */}
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          if (!disabled) setIsDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled && !isDragging) setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          if (e.currentTarget === e.target) {
            setIsDragging(false);
          }
        }}
        onDrop={handleDrop}
        className={`rounded-md border transition-colors ${
          isDragging
            ? 'border-amber-500 bg-amber-500/5'
            : 'border-slate-800 bg-slate-950 focus-within:border-amber-500'
        }`}
      >
        <textarea
          id={id}
          rows={rows}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="w-full px-4 py-3 bg-transparent text-sm text-white leading-relaxed placeholder:text-slate-500 focus:outline-none resize-y"
        />

        {/* Subtle Drop / Supported Formats Bar */}
        <div className="px-3.5 py-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Upload className="w-3 h-3 text-slate-500" aria-hidden="true" />
            {isDragging
              ? 'Drop files here to attach alongside your prompt'
              : 'Drop or attach JSON, TXT, MD, CSV, SRT, YAML, or XML files alongside your prompt'}
          </span>
          {attachments.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onAttachmentsChange([]);
                setUploadError(null);
              }}
              className="text-slate-400 hover:text-white underline cursor-pointer"
            >
              Clear files
            </button>
          )}
        </div>
      </div>

      {/* Validation Error */}
      {uploadError && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2"
        >
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="text-rose-300 hover:text-white cursor-pointer"
            aria-label="Dismiss file upload error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Attached Files List (Unboxed metadata, hairline separators) */}
      {attachments.length > 0 && (
        <div className="rounded-md border border-slate-800 bg-slate-950/70 divide-y divide-slate-800/80">
          {attachments.map((file) => {
            const isExpanded = Boolean(expandedIds[file.id]);
            const canApplyOverrides =
              Boolean(onApplyJsonOverrides) && hasApplicableFormOverrides(file.overrides);
            const overrideLabels = summarizeJsonOverrides(file.overrides);
            const isApplied = Boolean(appliedIds[file.id]);

            return (
              <div key={file.id} className="p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileFormatIcon format={file.format} />
                    <div className="min-w-0">
                      <div
                        className="text-xs font-medium text-white truncate"
                        title={file.name}
                      >
                        {file.name}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                        {file.format.toUpperCase()} · {formatAttachmentBytes(file.sizeBytes)} ·{' '}
                        {file.wordCount} words
                        {file.summary ? ` · ${file.summary}` : ''}
                        {file.truncated ? ' · trimmed' : ''}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {canApplyOverrides && (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => handleApplyOverrides(file)}
                        title={
                          overrideLabels.length > 0
                            ? `Apply detected fields: ${overrideLabels.join(', ')}`
                            : 'Apply detected JSON settings'
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 font-medium transition-colors cursor-pointer"
                      >
                        {isApplied ? (
                          <>
                            <Check className="w-3 h-3" aria-hidden="true" />
                            Applied
                          </>
                        ) : (
                          <>
                            <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
                            Apply settings
                          </>
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleInsertIntoPrompt(file)}
                      className="px-2 py-1 rounded border border-slate-700 hover:border-slate-600 text-slate-300 hover:text-white transition-colors cursor-pointer"
                    >
                      Insert text
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedIds((prev) => ({ ...prev, [file.id]: !prev[file.id] }))
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-800 hover:border-slate-700 text-slate-400 hover:text-white transition-colors cursor-pointer"
                    >
                      {isExpanded ? (
                        <>
                          Hide
                          <ChevronUp className="w-3 h-3" aria-hidden="true" />
                        </>
                      ) : (
                        <>
                          Preview
                          <ChevronDown className="w-3 h-3" aria-hidden="true" />
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleRemove(file.id)}
                      aria-label={`Remove ${file.name}`}
                      className="p-1 text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <pre className="p-2.5 rounded bg-slate-900/90 border border-slate-800 text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-words max-h-40 overflow-auto">
                    {file.previewText}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}

      {helperTip && (
        <p className="text-xs text-slate-400">
          Tip: {helperTip}
        </p>
      )}
    </div>
  );
}
