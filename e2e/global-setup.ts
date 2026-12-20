/**
 * Starts everything the browser test needs without any external account:
 * - Firebase Auth emulator (email/password sign-in, no Google)
 * - PGlite over a local TCP socket, with the real Drizzle migrations applied
 * - A seeded test project whose scenes have known production blockers
 * - The Next.js dev server connected to the emulator and the test database
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const ROOT = process.cwd();
const NEXT_PORT = Number(process.env.E2E_PORT || 3100);
const AUTH_PORT = 9099;
const STATE_FILE = path.join(ROOT, 'test-results', 'e2e-state.json');

const E2E_EMAIL = 'editor-blockers@storyframe.test';
const E2E_PASSWORD = 'StoryFrame-E2E-Password-2026';
const E2E_PROJECT_TITLE = 'StoryFrame AI Browser Test: Production Blockers';

interface SceneFixture {
  sceneNumber: number;
  title: string;
  narrationText: string;
  imageUrl?: string;
  imageObjectKey?: string;
  audioObjectKey?: string;
  voiceProvider?: string;
}

const SCENE_FIXTURES: SceneFixture[] = [
  {
    sceneNumber: 1,
    title: 'Ready scene',
    narrationText: 'Scene one has a real keyframe and a real voiceover.',
    imageObjectKey: 'e2e/editor-blockers/scene_01_keyframe.png',
    audioObjectKey: 'e2e/editor-blockers/scene_01_narration.wav',
    voiceProvider: 'elevenlabs',
  },
  {
    sceneNumber: 2,
    title: 'Bundled keyframe scene',
    narrationText: 'Scene two uses a bundled image instead of a generated keyframe.',
    imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
    audioObjectKey: 'e2e/editor-blockers/scene_02_narration.wav',
    voiceProvider: 'elevenlabs',
  },
  {
    sceneNumber: 3,
    title: 'Synthetic voice scene',
    narrationText: 'Scene three has a keyframe but uses the synthetic fallback voice.',
    imageObjectKey: 'e2e/editor-blockers/scene_03_keyframe.png',
    audioObjectKey: 'e2e/editor-blockers/scene_03_narration.wav',
    voiceProvider: 'storyframe_dsp_fallback',
  },
  {
    sceneNumber: 4,
    title: 'Missing media scene',
    narrationText: 'Scene four has no keyframe and no voiceover.',
  },
];

const firebaseConfig = JSON.parse(
  readFileSync(path.join(ROOT, 'firebase-applet-config.json'), 'utf8')
) as { projectId: string };

function bin(name: string): string {
  return path.join(
    ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? `${name}.cmd` : name
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function tail(text: string): string {
  return text.trim().split('\n').slice(-30).join('\n');
}

async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child || !isRunning(child)) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (isRunning(child)) child.kill('SIGKILL');
  }, 5000);
  await exited;
  clearTimeout(timer);
}

function captureOutput(child: ChildProcess): () => string {
  let output = '';
  const record = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-20_000);
  };
  child.stdout?.on('data', record);
  child.stderr?.on('data', record);
  return () => output;
}

async function waitFor(
  label: string,
  child: ChildProcess,
  getOutput: () => string,
  check: () => Promise<boolean>,
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not ready yet';

  while (Date.now() < deadline) {
    if (!isRunning(child)) {
      throw new Error(
        `${label} exited before it was ready (code ${child.exitCode ?? child.signalCode}).\n${tail(getOutput())}`
      );
    }
    try {
      if (await check()) return;
      lastError = 'no answer yet';
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(300);
  }

  throw new Error(`Timed out waiting for ${label}: ${lastError}.\n${tail(getOutput())}`);
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function createEmulatorUser(
  emulator: ChildProcess,
  getOutput: () => string
): Promise<string> {
  await waitFor(
    'Firebase Auth emulator',
    emulator,
    getOutput,
    () => canConnect(AUTH_PORT),
    90_000
  );

  const deadline = Date.now() + 30_000;
  let lastError = 'no response yet';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(
        `http://127.0.0.1:${AUTH_PORT}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=storyframe-e2e`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: E2E_EMAIL,
            password: E2E_PASSWORD,
            returnSecureToken: true,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        localId?: string;
        error?: { message?: string };
      };
      if (res.ok && data.localId) return data.localId;
      lastError = `HTTP ${res.status} ${data.error?.message ?? ''}`.trim();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(300);
  }

  throw new Error(
    `Could not create the Auth emulator test user: ${lastError}.\n${tail(getOutput())}`
  );
}

async function seedBlockedProject(
  db: PGlite,
  uid: string
): Promise<number> {
  await db.query(
    `INSERT INTO profiles (uid, email, display_name, role, plan_tier, credits_remaining)
     VALUES ($1, $2, 'Browser Test Director', 'director', 'draft_starter', 100)`,
    [uid, E2E_EMAIL]
  );

  const project = await db.query<{ id: number }>(
    `INSERT INTO projects
       (user_uid, title, description, format_type, generation_mode, target_duration_sec, aspect_ratio, visual_style, quality_tier, target_platform, status, progress)
     VALUES ($1, $2, 'Browser test for production blockers in the video editor.', 'short_form', 'text_to_video', 24, '16:9', 'Cinematic Documentary', 'fast_preview', 'YouTube', 'needs_attention', 95)
     RETURNING id`,
    [uid, E2E_PROJECT_TITLE]
  );
  const projectId = project.rows[0].id;

  for (const fixture of SCENE_FIXTURES) {
    const scene = await db.query<{ id: number }>(
      `INSERT INTO scenes
         (project_id, scene_number, chapter_title, title, narration_text, visual_description, image_prompt, video_prompt, duration_sec, trim_start_sec, trim_end_sec, text_overlay, image_url, image_object_key, audio_object_key, status, qa_score)
       VALUES ($1, $2, 'Act I', $3, $4, 'Browser test scene visual', 'Browser test image prompt', 'Slow Dolly In', 6, 0, 6, '', $5, $6, $7, $8, 96)
       RETURNING id`,
      [
        projectId,
        fixture.sceneNumber,
        fixture.title,
        fixture.narrationText,
        fixture.imageUrl ?? null,
        fixture.imageObjectKey ?? null,
        fixture.audioObjectKey ?? null,
        fixture.sceneNumber === 1 ? 'completed' : 'needs_attention',
      ]
    );
    const sceneId = scene.rows[0].id;

    if (fixture.imageObjectKey) {
      await db.query(
        `INSERT INTO assets (user_uid, project_id, scene_id, title, asset_type, storage_provider, object_key, media_url, mime_type, provider_name)
         VALUES ($1, $2, $3, $4, 'image', 'cloudflare_r2', $5, '', 'image/png', 'pexels')`,
        [uid, projectId, sceneId, `Scene ${fixture.sceneNumber} keyframe`, fixture.imageObjectKey]
      );
    }
    if (fixture.audioObjectKey && fixture.voiceProvider) {
      await db.query(
        `INSERT INTO assets (user_uid, project_id, scene_id, title, asset_type, storage_provider, object_key, media_url, mime_type, provider_name)
         VALUES ($1, $2, $3, $4, 'audio', 'cloudflare_r2', $5, '', 'audio/wav', $6)`,
        [
          uid,
          projectId,
          sceneId,
          `Scene ${fixture.sceneNumber} voiceover`,
          fixture.audioObjectKey,
          fixture.voiceProvider,
        ]
      );
    }
  }

  return projectId;
}

async function applyMigrations(db: PGlite): Promise<void> {
  const dir = path.join(ROOT, 'drizzle');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = readFileSync(path.join(dir, file), 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) {
      await db.exec(statement);
    }
  }
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  rmSync(STATE_FILE, { force: true });

  let emulator: ChildProcess | null = null;
  let nextServer: ChildProcess | null = null;
  let pglite: PGlite | null = null;
  let socket: PGLiteSocketServer | null = null;

  const cleanup = async (): Promise<void> => {
    await stopChild(nextServer);
    await stopChild(emulator);
    if (socket) await socket.stop().catch(() => undefined);
    if (pglite) await pglite.close().catch(() => undefined);
    rmSync(STATE_FILE, { force: true });
  };

  try {
    emulator = spawn(
      bin('firebase'),
      [
        'emulators:start',
        '--only',
        'auth',
        '--project',
        firebaseConfig.projectId,
        '--config',
        path.join(ROOT, 'firebase.json'),
      ],
      {
        cwd: ROOT,
        env: { ...process.env, CI: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const emulatorOutput = captureOutput(emulator);
    const uid = await createEmulatorUser(emulator, emulatorOutput);

    pglite = await PGlite.create();
    socket = new PGLiteSocketServer({
      db: pglite,
      host: '127.0.0.1',
      port: 0,
      maxConnections: 20,
    });
    await socket.start();
    const connection = socket.getServerConn();
    const separator = connection.lastIndexOf(':');
    const sqlHost = connection.slice(0, separator);
    const sqlPort = connection.slice(separator + 1);

    await applyMigrations(pglite);
    const projectId = await seedBlockedProject(pglite, uid);

    nextServer = spawn(
      bin('next'),
      ['dev', '-H', '127.0.0.1', '-p', String(NEXT_PORT)],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          SQL_HOST: sqlHost,
          SQL_PORT: sqlPort,
          SQL_DB_NAME: 'postgres',
          SQL_USER: 'postgres',
          SQL_PASSWORD: 'postgres',
          FIREBASE_PROJECT_ID: firebaseConfig.projectId,
          FIREBASE_AUTH_EMULATOR_HOST: `127.0.0.1:${AUTH_PORT}`,
          NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: `http://127.0.0.1:${AUTH_PORT}`,
          NEXT_TELEMETRY_DISABLED: '1',
          DISABLE_HMR: 'true',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const nextOutput = captureOutput(nextServer);
    await waitFor(
      'Next.js dev server',
      nextServer,
      nextOutput,
      async () => {
        const res = await fetch(`http://127.0.0.1:${NEXT_PORT}/`, {
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return true;
      },
      180_000
    );

    writeFileSync(
      STATE_FILE,
      JSON.stringify(
        {
          email: E2E_EMAIL,
          password: E2E_PASSWORD,
          projectId,
          projectTitle: E2E_PROJECT_TITLE,
        },
        null,
        2
      )
    );
    console.log(
      `[e2e] Auth emulator, PGlite and Next.js are ready. Seeded project #${projectId}.`
    );
  } catch (error) {
    await cleanup();
    throw error;
  }

  return cleanup;
}
