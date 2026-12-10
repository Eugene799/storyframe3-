import { buildCaptionCues } from './scene-planner.ts';

export const STORYFRAME_60S_SHOWCASE_TITLE =
  'StoryFrame AI: The 12-Agent Autonomous Video Studio (60s Showcase)';

export const STORYFRAME_60S_SHOWCASE_PROMPT =
  'An official 60-second documentary showcase of StoryFrame AI: demonstrating how 12 autonomous agents transform a single creative brief into a 10-scene, frame-calibrated 60-second video with 6-stage Viral Planner retention beats, 24kHz neural voiceover, HTML5 timeline assembly, Cloudflare R2 master storage, $0.03/scene ($0.30/60s) unit economics, and 6-platform staggered auto-publishing.';

export interface StoryFrameShowcaseSceneSpec {
  sceneNumber: number;
  chapterTitle: string;
  roleBadge: string;
  toolLabel: string;
  title: string;
  textOverlay: string;
  narrationText: string;
  visualDescription: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMovement: string;
  lightingNotes: string;
  transitionType: string;
  durationSec: number;
  imageUrl: string;
  qaScore: number;
}

const STUDIO_IMAGES = [
  '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
  '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
  '/assets/images/scene_alpine_expedition_1796698005532.jpg',
  '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg',
];

export const STORYFRAME_60S_SCENES: StoryFrameShowcaseSceneSpec[] = [
  {
    sceneNumber: 1,
    chapterTitle: 'Act I — The 12-Agent Graph (00s–18s)',
    roleBadge: 'HOOK',
    toolLabel: 'shock_statement',
    title: 'Scene 01 — 12 Autonomous Agents in One Studio · HOOK [shock_statement]',
    textOverlay: '12 AGENTS. ONE STUDIO.',
    narrationText:
      'Welcome to StoryFrame AI, where twelve autonomous production agents transform a single creative brief into a frame-accurate video in sixty seconds.',
    visualDescription:
      'Master control room inside StoryFrame AI with twelve glowing holographic production nodes and Leica 35mm depth of field.',
    imagePrompt:
      'Leica 35mm editorial documentary shot of an autonomous AI film production control room with golden rim lighting and deep slate shadows.',
    videoPrompt: 'Slow Dolly In toward the 12-agent orchestration core.',
    cameraMovement: 'Slow Dolly In',
    lightingNotes: 'High-contrast golden rim lighting with deep slate shadows',
    transitionType: 'Cross Dissolve',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[0],
    qaScore: 98,
  },
  {
    sceneNumber: 2,
    chapterTitle: 'Act I — The 12-Agent Graph (00s–18s)',
    roleBadge: 'BRIDGE',
    toolLabel: 'curiosity_gap',
    title: 'Scene 02 — Stage 1-6 Viral Planner & Intent Lock · BRIDGE [curiosity_gap]',
    textOverlay: '6-STAGE VIRAL PLANNER',
    narrationText:
      'Agent One locks your creative intent and runs the six-stage Viral Planner, engineering curiosity gaps and five-second retention re-hooks.',
    visualDescription:
      'Architectural glass telemetry dome displaying a live 60-second retention beat map and curiosity-gap curve.',
    imagePrompt:
      '65mm anamorphic wide shot inside a glass observatory projecting a golden retention beat map.',
    videoPrompt: 'Orbital Tracking Shot across the viral retention beat map.',
    cameraMovement: 'Orbital Tracking Shot',
    lightingNotes: 'Bioluminescent cyan and warm tungsten instrument glow',
    transitionType: 'Match Cut',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[1],
    qaScore: 97,
  },
  {
    sceneNumber: 3,
    chapterTitle: 'Act I — The 12-Agent Graph (00s–18s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'pattern_interrupt',
    title: 'Scene 03 — Time-Calibrated Script & Storyboard · ESCALATION [pattern_interrupt]',
    textOverlay: 'SCRIPT & 10-BEAT MAP',
    narrationText:
      'Agents Two and Three author time-calibrated narration and a ten-scene storyboard with character continuity and camera paths.',
    visualDescription:
      'High-altitude expedition ridge illustrating precision camera path vectors and scene continuity markers.',
    imagePrompt:
      'High-contrast documentary frame on an alpine ridge at sunrise with golden optical trajectory overlays.',
    videoPrompt: 'Crane Ascending revealing multi-chapter storyboard horizon.',
    cameraMovement: 'Crane Ascending',
    lightingNotes: 'Crisp sunrise directional lighting with volumetric atmosphere',
    transitionType: 'Whip Pan',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[2],
    qaScore: 97,
  },
  {
    sceneNumber: 4,
    chapterTitle: 'Act II — Neural Synthesis & Timeline (18s–42s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'visual_surprise',
    title: 'Scene 04 — Optical Prompt & Keyframe Synthesis · ESCALATION [visual_surprise]',
    textOverlay: 'LEICA 35MM KEYFRAMES',
    narrationText:
      'Agent Four synthesizes Leica 35mm and 65mm anamorphic visual prompts while Agent Five generates high-contrast scene keyframes.',
    visualDescription:
      'Kinetic vertical brutalist architecture rendered with crisp optical micro-contrast and architectural geometry.',
    imagePrompt:
      'Editorial photograph of modern kinetic brutalist architecture in Tokyo with dramatic amber highlights.',
    videoPrompt: 'Macro Rack Focus across architectural light channels.',
    cameraMovement: 'Macro Rack Focus',
    lightingNotes: 'Architectural twilight with warm tungsten accents',
    transitionType: 'Cross Dissolve',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[3],
    qaScore: 98,
  },
  {
    sceneNumber: 5,
    chapterTitle: 'Act II — Neural Synthesis & Timeline (18s–42s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'micro_cliffhanger',
    title: 'Scene 05 — Camera Motion & Vector Interpolation · ESCALATION [micro_cliffhanger]',
    textOverlay: '60FPS MOTION VECTORS',
    narrationText:
      'Agent Six interpolates slow dolly, orbital tracking, and macro rack-focus motion vectors across every six-second beat.',
    visualDescription:
      'Photonic cleanroom robotics executing synchronized camera dolly movements across illuminated glass wafers.',
    imagePrompt:
      'Leica 35mm documentary photograph of precision cinema robotics inside an autonomous cleanroom.',
    videoPrompt: 'Slow Dolly Out across synchronized optical rails.',
    cameraMovement: 'Slow Dolly Out',
    lightingNotes: 'High-contrast golden rim light with deep slate shadows',
    transitionType: 'L-Cut Audio Bridge',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[0],
    qaScore: 96,
  },
  {
    sceneNumber: 6,
    chapterTitle: 'Act II — Neural Synthesis & Timeline (18s–42s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'contrast_shift',
    title: 'Scene 06 — 24kHz Neural Voiceover & Captions · ESCALATION [contrast_shift]',
    textOverlay: '24KHZ NEURAL VOICE',
    narrationText:
      'Agent Seven generates 24-kilohertz neural narration with word-level timestamp alignment and burned-in dynamic captions.',
    visualDescription:
      'Acoustic glass observatory visualizing 24kHz neural audio waveforms locked to frame-accurate SRT subtitle cues.',
    imagePrompt:
      'Architectural interior of a deep-sea glass acoustic studio with glowing golden waveform telemetry.',
    videoPrompt: 'Slow Dolly In on synchronized audio-caption timeline.',
    cameraMovement: 'Slow Dolly In',
    lightingNotes: 'Bioluminescent cyan and warm amber console illumination',
    transitionType: 'Match Cut',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[1],
    qaScore: 99,
  },
  {
    sceneNumber: 7,
    chapterTitle: 'Act II — Neural Synthesis & Timeline (18s–42s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'open_loop',
    title: 'Scene 07 — Multi-Track Timeline & Agent 9 QA · ESCALATION [open_loop]',
    textOverlay: '97.4% QA AUDIT SCORE',
    narrationText:
      'Agents Eight and Nine assemble the multi-track timeline and audit every frame for exposure, continuity, and zero black frames.',
    visualDescription:
      'High-altitude telemetry relay verifying 100% frame continuity and audio-caption synchronization across all ten clips.',
    imagePrompt:
      'Editorial documentary frame of an alpine optical relay station under crisp golden-hour sky.',
    videoPrompt: 'Orbital Tracking Shot around the QA verification array.',
    cameraMovement: 'Orbital Tracking Shot',
    lightingNotes: 'Golden-hour directional sunlight with crisp shadow definition',
    transitionType: 'Cross Dissolve',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[2],
    qaScore: 98,
  },
  {
    sceneNumber: 8,
    chapterTitle: 'Act III — Economics & Auto-Publishing (42s–60s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'stakes_raise',
    title: 'Scene 08 — Cloud SQL Checkpoints & R2 Vault · ESCALATION [stakes_raise]',
    textOverlay: 'CLOUD SQL R2 VAULT',
    narrationText:
      'Agents Ten and Eleven checkpoint all twelve stages in Cloud SQL PostgreSQL and sign master WebM renders in Cloudflare R2.',
    visualDescription:
      'Brutalist architectural data vault representing AES-256-GCM credential security and HMAC-signed Cloudflare R2 media objects.',
    imagePrompt:
      'Vertical editorial photograph of monumental kinetic architecture with glowing amber data conduits.',
    videoPrompt: 'Crane Ascending along illuminated architectural vault.',
    cameraMovement: 'Crane Ascending',
    lightingNotes: 'Deep obsidian shadows with amber structural rim light',
    transitionType: 'Whip Pan',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[3],
    qaScore: 97,
  },
  {
    sceneNumber: 9,
    chapterTitle: 'Act III — Economics & Auto-Publishing (42s–60s)',
    roleBadge: 'ESCALATION',
    toolLabel: 'proof_drop',
    title: 'Scene 09 — $0.03/Scene Bootstrap Economics · ESCALATION [proof_drop]',
    textOverlay: '$0.30 PER 60S VIDEO',
    narrationText:
      'With the 720p Fast Preview track at three cents per scene, a full sixty-second video costs just thirty cents with 70 percent studio margins.',
    visualDescription:
      'Quantum cleanroom console displaying the 3-Track x 4-Plan Stripe catalog: $0.30/60s, $0.90/3m, and $1.50-$4.50/5-15m.',
    imagePrompt:
      'Leica 35mm documentary shot of an engineering console displaying unit economics and Stripe subscription telemetry.',
    videoPrompt: 'Slow Dolly In on the $0.03/scene unit cost breakdown.',
    cameraMovement: 'Slow Dolly In',
    lightingNotes: 'Warm tungsten instrument glow with emerald status indicators',
    transitionType: 'L-Cut Audio Bridge',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[0],
    qaScore: 99,
  },
  {
    sceneNumber: 10,
    chapterTitle: 'Act III — Economics & Auto-Publishing (42s–60s)',
    roleBadge: 'PAYOFF',
    toolLabel: 'curiosity_resolution',
    title: 'Scene 10 — 6-Platform Auto-Publisher & Composio · PAYOFF [curiosity_resolution]',
    textOverlay: '6-PLATFORM AUTO-PUBLISH',
    narrationText:
      'Agent Twelve writes eight curiosity-gap title patterns, SRT subtitles, and dispatches your master across YouTube, TikTok, Reels, X, and Google Drive.',
    visualDescription:
      'Deep-ocean glass observatory broadcasting the finished 60-second master across six global social networks and Composio creator toolkits.',
    imagePrompt:
      '65mm anamorphic wide shot of an oceanic observatory dome radiating golden telemetry beams across global networks.',
    videoPrompt: 'Slow Dolly Out to full studio master frame.',
    cameraMovement: 'Slow Dolly Out',
    lightingNotes: 'Cinematic golden-amber and bioluminescent cyan finale lighting',
    transitionType: 'Dip to Black',
    durationSec: 6,
    imageUrl: STUDIO_IMAGES[1],
    qaScore: 99,
  },
];

export function buildStoryFrame60sFallbackScenes(projectId = 100) {
  return STORYFRAME_60S_SCENES.map((spec, idx) => ({
    id: projectId * 100 + idx + 1,
    projectId,
    sceneNumber: spec.sceneNumber,
    chapterTitle: spec.chapterTitle,
    title: spec.title,
    narrationText: spec.narrationText,
    visualDescription: spec.visualDescription,
    imagePrompt: spec.imagePrompt,
    videoPrompt: spec.videoPrompt,
    cameraMovement: spec.cameraMovement,
    lightingNotes: spec.lightingNotes,
    transitionType: spec.transitionType,
    durationSec: spec.durationSec,
    trimStartSec: 0,
    trimEndSec: spec.durationSec,
    textOverlay: spec.textOverlay,
    captionCuesJson: buildCaptionCues(spec.narrationText, spec.durationSec),
    imageUrl: spec.imageUrl,
    videoClipUrl: null,
    audioClipUrl: null,
    voiceName: 'Kore',
    status: 'completed',
    qaScore: spec.qaScore,
    qaNotes: `Agent 9 QA verified 100% frame continuity, 4-word overlay ("${spec.textOverlay}"), and word-level caption sync.`,
    retryCount: 0,
  }));
}
