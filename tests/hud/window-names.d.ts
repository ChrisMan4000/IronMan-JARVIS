// The names that the HUD scripts and hud.html put on window, for the type check of the JSDoc comments:
//   tsc -p tests/hud
// The types themselves are the @typedef comments of the scripts. What the names are for: frontend/public/hud-shared.js.
declare const HUD_CREDIT: string;

interface Window {
  HUDS: HudSettings;
  HUD_VERSION?: string;
  HUD_DATE?: string;
  HOME_CFG?: HomePlace;
  JarvisHud: typeof JarvisHud;
  JarvisPanel: SettingsPanel;
  JarvisBrain?: (canvas: HTMLCanvasElement, options?: { detail?: number; fps?: number }) => RunningBrain | null;
  VoiceTerrain?: (canvas: HTMLCanvasElement) => RunningTerrain | null;
  JarvisWave?: (canvas: HTMLCanvasElement) => RunningWave | null;
  PHN: boolean;
  WXD: boolean;
  WXBTN?: Rect;
  WXBOX?: Rect & { u: number };
  jvVoice: VoiceControl;
  jvWeatherDetails: (on: boolean) => void;
  jvQvKind: () => string | null;
  jvQvLive: () => boolean;
  jvMoodMsg?: (message: { status?: string; msg?: string }) => void;
  jvMoodHeard?: (mood: HeardMood | null) => HeardMood | null;
  jvMoodClip?: (clip: Blob) => Promise<HeardMood | null>;
  jvMoodTag?: (text: string, mood: HeardMood) => MoodUse;
  startLiveVoice: () => void;
  startMood: () => void;
  startSettings: () => void;
  startVersionLabel: () => void;
  startChatterboxVoices: () => void;
  startWeatherDetails: () => void;
}

// older Safari
interface Navigator {
  standalone?: boolean;
}
interface Document {
  webkitFullscreenElement?: Element;
}
interface HTMLElement {
  webkitRequestFullscreen?: (options?: FullscreenOptions) => void;
}

// hud-phone-audio.js runs as an AudioWorklet, which TypeScript has no library for
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;
