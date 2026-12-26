'use client';

import React, { useState } from 'react';
import { Link2, Sparkles, Wand2 } from 'lucide-react';
import type {
  PromptGeneratorFields,
  PromptGeneratorSource,
} from '@/src/lib/prompt-generator.ts';

interface PromptGeneratorPanelProps {
  idToken: string | null;
  onApply: (
    fields: PromptGeneratorFields,
    meta: {
      providerUsed: 'ollama_cloud' | 'deterministic';
      source: PromptGeneratorSource;
      inputWasUrl: boolean;
    }
  ) => void;
  onBanner: (type: 'success' | 'error', message: string) => void;
  disabled?: boolean;
  title?: string;
  helperText?: string;
}

export default function PromptGeneratorPanel({
  idToken,
  onApply,
  onBanner,
  disabled = false,
  title = 'AI Prompt Generator',
  helperText = 'Type an idea or paste a link. StoryFrame writes the prompt and fills every field below.',
}: PromptGeneratorPanelProps) {
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = input.trim();
  const looksLikeUrl = /^(https?:\/\/|www\.)\S+$/i.test(trimmed);

  const handleGenerate = async () => {
    if (!trimmed) {
      setError('Enter an idea or paste a URL first.');
      return;
    }
    if (!idToken) {
      const msg = 'Sign in with Google to generate a prompt and auto-fill the fields.';
      setError(msg);
      onBanner('error', msg);
      return;
    }

    setIsGenerating(true);
    setError(null);
    try {
      const res = await fetch('/api/prompt/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ input: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.fields) {
        const msg = data.error || 'Could not generate a prompt. Try again.';
        setError(msg);
        onBanner('error', msg);
        return;
      }

      onApply(data.fields as PromptGeneratorFields, {
        providerUsed: data.providerUsed === 'ollama_cloud' ? 'ollama_cloud' : 'deterministic',
        source: data.source as PromptGeneratorSource,
        inputWasUrl: looksLikeUrl,
      });

      const engine = data.providerUsed === 'ollama_cloud' ? 'Ollama Cloud' : 'built-in prompt builder';
      const from = looksLikeUrl ? 'the URL' : 'your idea';
      const note =
        Array.isArray(data.notes) && data.notes.length > 0 ? ` Note: ${data.notes[0]}` : '';
      onBanner(
        'success',
        `Generated "${data.fields.title}" from ${from} with ${engine}. All fields are filled. Review them, then start production.${note}`
      );
    } catch {
      const msg = 'Network error while generating the prompt.';
      setError(msg);
      onBanner('error', msg);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <section
      aria-label={title}
      className="rounded-lg border border-amber-500/40 bg-slate-900/70 p-5 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" aria-hidden="true" />
            {title}
          </h2>
          <p className="text-xs text-slate-400 mt-1">{helperText}</p>
        </div>
        <span className="text-[11px] font-mono text-amber-300/90 inline-flex items-center gap-1 shrink-0">
          {looksLikeUrl ? (
            <>
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              URL mode
            </>
          ) : (
            <>
              <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
              Idea mode
            </>
          )}
        </span>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <textarea
          id="prompt-generator-input"
          rows={2}
          value={input}
          disabled={disabled || isGenerating}
          onChange={(e) => {
            setInput(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isGenerating && !disabled) {
              e.preventDefault();
              void handleGenerate();
            }
          }}
          placeholder="Example: How solid-state batteries stop thermal runaway — or paste a video, blog, app store, GitHub, or any public URL"
          className="flex-1 w-full px-3.5 py-2.5 rounded-md bg-slate-950 border border-slate-800 text-sm text-white leading-relaxed placeholder:text-slate-500 focus:border-amber-500 focus:outline-none resize-y"
        />
        <button
          type="button"
          onClick={() => void handleGenerate()}
          disabled={disabled || isGenerating || !trimmed}
          className="px-4 py-2.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs disabled:opacity-50 flex items-center justify-center gap-2 shrink-0 transition-colors cursor-pointer"
        >
          <Wand2 className={`w-4 h-4 ${isGenerating ? 'animate-pulse' : ''}`} aria-hidden="true" />
          {isGenerating ? 'Generating Prompt...' : looksLikeUrl ? 'Generate from URL & Auto-Fill' : 'Generate & Auto-Fill'}
        </button>
      </div>

      <p className="text-[11px] text-slate-400">
        Auto-fills: title, creative prompt, format, duration, aspect ratio, visual style, platform,
        voice, quality, pacing, provider mix, and budget cap. Press Ctrl/Cmd + Enter to run.
        {!idToken && ' Sign in with Google to use it.'}
      </p>
      <p className="text-[11px] text-slate-500">
        Accepted links: videos (YouTube, Vimeo, Dailymotion, TikTok, and other video pages), blogs
        and articles, app store pages (Apple App Store, Google Play), GitHub repositories, and
        other public pages.
      </p>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
    </section>
  );
}
