import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import {
  generatePromptFromInput,
  PROMPT_GENERATOR_MAX_INPUT_CHARS,
} from '@/src/lib/prompt-generator.ts';

/**
 * POST /api/prompt/generate
 *
 * Turns a plain idea or a public URL into a full StoryFrame production brief:
 * title, creative prompt, format, duration, aspect ratio, style, platform, voice, quality,
 * pacing, provider routing, and budget cap.
 *
 * - Uses Ollama Cloud (OLLAMA_API_KEY) when configured, with a deterministic local builder as fallback.
 * - Reads public HTML/text pages safely (blocks localhost and private network addresses).
 * - Reads YouTube video title, description, and tags through YouTube Data API when a key is set.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'prompt_generate',
      maxRequests: 20,
      windowMs: 60_000,
      label: 'AI prompt generation',
    });

    const parsedBody = await readJsonRequestBodyWithLimit(req, 131072);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body as { input?: unknown };
    const input = typeof body.input === 'string' ? body.input : '';
    if (!input.trim()) {
      return NextResponse.json(
        { ok: false, error: 'Enter an idea or paste a URL to generate a prompt.' },
        { status: 400 }
      );
    }
    if (input.trim().length > PROMPT_GENERATOR_MAX_INPUT_CHARS) {
      return NextResponse.json(
        {
          ok: false,
          error: `Input is too long. Keep it under ${PROMPT_GENERATOR_MAX_INPUT_CHARS} characters.`,
        },
        { status: 400 }
      );
    }

    try {
      const result = await generatePromptFromInput(input);
      return NextResponse.json({ ok: true, ...result });
    } catch (genError) {
      return NextResponse.json(
        {
          ok: false,
          error:
            genError instanceof Error
              ? genError.message
              : 'Could not generate a prompt from that input.',
        },
        { status: 400 }
      );
    }
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Prompt generation failed');
  }
}
