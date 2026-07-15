"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createOrbScene, type OrbSceneApi } from "@/lib/orbScene";
import { HandTracker, type TrackerStatus } from "@/lib/handTracker";

/* ─────────────────────────────────────────────────────────────────────────────
   SpeechRecognition type declarations
   (The Web Speech API is not in TypeScript's standard lib types)
───────────────────────────────────────────────────────────────────────────── */
interface SpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}
interface SpeechRecognitionResult {
  readonly length: number;
  readonly isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}
interface SpeechRecognitionResultList {
  readonly length: number;
  [index: number]: SpeechRecognitionResult;
}
interface SpeechRecognitionEvent extends Event {
  readonly results: SpeechRecognitionResultList;
}
interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
}
interface SpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechRecognitionEvent) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

/* ─────────────────────────────────────────────────────────────────────────────
   Types & constants
───────────────────────────────────────────────────────────────────────────── */
type CameraState = "off" | "starting" | "on" | "error";
type VoiceState = "off" | "unavailable" | "listening" | "processing" | "error";

const MODE_LABEL: Record<TrackerStatus["mode"], string> = {
  idle: "STANDBY",
  spin: "SPIN",
  zoom: "ZOOM",
};

const VOICE_LABEL: Record<VoiceState, string> = {
  off: "VOICE OFF",
  unavailable: "VOICE N/A",
  listening: "LISTENING",
  processing: "PROCESSING",
  error: "MIC BLOCKED",
};

/** Patterns handled locally in the browser — no AI fetch needed */
const SIMPLE_PATTERNS: Array<{ re: RegExp; action: string }> = [
  { re: /zoom in|move in|closer/, action: "orbZoomIn" },
  { re: /zoom out|move out|further|farther/, action: "orbZoomOut" },
  { re: /reset|recenter|home|center view/, action: "orbReset" },
  {
    re: /gesture.*on|camera.*on|start gesture|enable gesture|hand.*on/,
    action: "orbGesturesOn",
  },
  {
    re: /gesture.*off|camera.*off|stop gesture|disable gesture|hand.*off/,
    action: "orbGesturesOff",
  },
];

/* ─────────────────────────────────────────────────────────────────────────────
   Component
───────────────────────────────────────────────────────────────────────────── */
export default function JarvisOrb() {
  /* ── Scene / tracker refs ─────────────────────────────────────────────── */
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<OrbSceneApi | null>(null);
  const trackerRef = useRef<HandTracker | null>(null);

  /* ── Voice refs (break stale-closure issues in event handlers) ────────── */
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const handleVoiceRef = useRef<((t: string) => Promise<void>) | null>(null);
  const voiceRunningRef = useRef(false);
  const startGesturesRef = useRef<(() => void) | null>(null);
  const stopGesturesRef = useRef<(() => void) | null>(null);

  /* ── React state ──────────────────────────────────────────────────────── */
  const [camera, setCamera] = useState<CameraState>("off");
  const [status, setStatus] = useState<TrackerStatus>({ hands: 0, mode: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceState>("off");
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  const [aiText, setAiText] = useState<string | null>(null);

  /* ── Toast helper ─────────────────────────────────────────────────────── */
  const showToast = useCallback((text: string) => {
    setToast({ text, id: Date.now() });
  }, []);

  /* ── Browser TTS (ULTRON speaks back) ────────────────────────────────── */
  const speak = useCallback((text: string) => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.85;
    u.pitch = 0.75;
    window.speechSynthesis.speak(u);
    setAiText(text);
    setTimeout(() => setAiText(null), 5000);
  }, []);

  /* ── Execute a parsed action ──────────────────────────────────────────── */
  const executeAction = useCallback(
    async (action: string, params: Record<string, string> = {}) => {
      // Orb actions — handled entirely in the browser
      if (action === "orbZoomIn") {
        sceneRef.current?.zoomIn();
        showToast("ZOOM IN");
        return;
      }
      if (action === "orbZoomOut") {
        sceneRef.current?.zoomOut();
        showToast("ZOOM OUT");
        return;
      }
      if (action === "orbReset") {
        sceneRef.current?.resetView();
        showToast("VIEW RESET");
        return;
      }
      if (action === "orbGesturesOn") {
        startGesturesRef.current?.();
        showToast("GESTURES ENABLED");
        return;
      }
      if (action === "orbGesturesOff") {
        stopGesturesRef.current?.();
        showToast("GESTURES DISABLED");
        return;
      }
      if (action === "speak") {
        speak(params.text ?? "");
        return;
      }

      // System actions — proxied through the local Next.js API
      showToast(action === "typeText" ? "TYPING IN 2s…" : `${action.toUpperCase()}…`);

      try {
        const res = await fetch("/api/system", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, params }),
        });
        const data = (await res.json()) as {
          ok: boolean;
          message?: string;
          files?: Array<string | { name: string; isDir: boolean }>;
          error?: string;
        };

        if (!data.ok) {
          showToast(data.error?.toUpperCase() ?? "SYSTEM ERROR");
          speak(data.error ?? "System error.");
          return;
        }

        // Handle file results
        if (action === "searchFiles" || action === "listFiles") {
          const files = data.files ?? [];
          if (files.length === 0) {
            showToast("NO FILES FOUND");
            speak("No files found.");
            return;
          }
          const names = files
            .slice(0, 5)
            .map((f) =>
              typeof f === "string" ? (f.split(/[\\/]/).pop() ?? f) : f.name,
            )
            .join(", ");
          showToast(`FOUND ${files.length} FILE${files.length !== 1 ? "S" : ""}`);
          speak(`Found ${files.length} file${files.length !== 1 ? "s" : ""}. ${names}`);

          // Auto-open if there is exactly one match
          if (files.length === 1 && typeof files[0] === "string") {
            const fp = files[0] as string;
            await fetch("/api/system", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "openFile", params: { filePath: fp } }),
            });
            showToast(`OPENING ${(fp.split(/[\\/]/).pop() ?? fp).toUpperCase()}`);
          }
          return;
        }

        if (data.message) {
          showToast(data.message.toUpperCase());
          speak(data.message);
        }
      } catch {
        showToast("SYSTEM ERROR");
        speak("System error.");
      }
    },
    [showToast, speak],
  );

  /* ── Handle a voice transcript ────────────────────────────────────────── */
  const handleVoiceInput = useCallback(
    async (transcript: string) => {
      const lower = transcript.toLowerCase().trim();

      // Try simple patterns first — no API round-trip
      for (const { re, action } of SIMPLE_PATTERNS) {
        if (re.test(lower)) {
          showToast(`"${transcript.slice(0, 32).toUpperCase()}"`);
          await executeAction(action);
          return;
        }
      }

      // Otherwise send to AI
      showToast(`"${transcript.slice(0, 32).toUpperCase()}"`);
      setVoiceState("processing");
      try {
        const res = await fetch("/api/ai", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ transcript }),
        });
        const data = (await res.json()) as {
          action: string;
          params?: Record<string, string>;
        };
        await executeAction(data.action, data.params ?? {});
      } catch {
        showToast("AI ERROR");
      } finally {
        setVoiceState("listening");
      }
    },
    [executeAction, showToast],
  );

  /* Keep voice handler ref in sync with latest closure */
  useEffect(() => {
    handleVoiceRef.current = handleVoiceInput;
  }, [handleVoiceInput]);

  /* ── Orb scene lifecycle ──────────────────────────────────────────────── */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const scene = createOrbScene(container);
    sceneRef.current = scene;
    return () => {
      trackerRef.current?.stop();
      trackerRef.current = null;
      scene.dispose();
      sceneRef.current = null;
    };
  }, []);

  /* ── Hand-gesture callbacks ───────────────────────────────────────────── */
  const stopGestures = useCallback(() => {
    trackerRef.current?.stop();
    trackerRef.current = null;
    setCamera("off");
    setStatus({ hands: 0, mode: "idle" });
  }, []);

  const startGestures = useCallback(async () => {
    const video = videoRef.current;
    const overlay = overlayRef.current;
    if (!video || !overlay || trackerRef.current) return;

    setCamera("starting");
    setError(null);

    const tracker = new HandTracker(video, overlay, {
      onRotate: (dt, dp) => sceneRef.current?.rotateBy(dt, dp),
      onZoom: (factor) => sceneRef.current?.zoomBy(factor),
      onStatus: setStatus,
    });
    trackerRef.current = tracker;

    try {
      await tracker.start();
      setCamera("on");
    } catch (err) {
      trackerRef.current = null;
      tracker.stop();
      setCamera("error");
      setError(
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "CAMERA ACCESS DENIED"
          : "TRACKING INIT FAILED",
      );
    }
  }, []);

  /* Keep gesture refs in sync */
  useEffect(() => {
    stopGesturesRef.current = stopGestures;
  }, [stopGestures]);
  useEffect(() => {
    startGesturesRef.current = startGestures;
  }, [startGestures]);

  const toggleGestures = useCallback(() => {
    if (trackerRef.current) stopGestures();
    else void startGestures();
  }, [startGestures, stopGestures]);

  /* ── Keyboard shortcuts ───────────────────────────────────────────────── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      switch (e.key) {
        case "+":
        case "=":
          sceneRef.current?.zoomIn();
          break;
        case "-":
        case "_":
          sceneRef.current?.zoomOut();
          break;
        case "r":
        case "R":
          sceneRef.current?.resetView();
          break;
        case "g":
        case "G":
          toggleGestures();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleGestures]);

  /* ── Voice recognition setup ──────────────────────────────────────────── */
  useEffect(() => {
    const SpeechRecognitionClass = (
      typeof window !== "undefined"
        ? ((window as unknown as Record<string, unknown>).SpeechRecognition ??
            (window as unknown as Record<string, unknown>).webkitSpeechRecognition)
        : undefined
    ) as (new () => SpeechRecognition) | undefined;

    if (!SpeechRecognitionClass) {
      setVoiceState("unavailable");
      return;
    }

    const rec = new SpeechRecognitionClass();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = "en-US";

    rec.onresult = (e: SpeechRecognitionEvent) => {
      const last = e.results[e.results.length - 1];
      if (last?.isFinal) void handleVoiceRef.current?.(last[0].transcript);
    };

    rec.onerror = (e: SpeechRecognitionErrorEvent) => {
      if (e.error === "not-allowed") setVoiceState("error");
    };

    // Auto-restart so recognition stays active continuously
    rec.onend = () => {
      if (voiceRunningRef.current) {
        setTimeout(() => {
          try {
            rec.start();
          } catch {
            /* ignore */
          }
        }, 100);
      }
    };

    recognitionRef.current = rec;
    voiceRunningRef.current = true;

    try {
      rec.start();
      setVoiceState("listening");
    } catch {
      setVoiceState("error");
    }

    return () => {
      voiceRunningRef.current = false;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        /* ignore */
      }
    };
  }, []); // mount once only

  /* ── Derived state ────────────────────────────────────────────────────── */
  const cameraOn = camera === "on";

  /* ── Render ───────────────────────────────────────────────────────────── */
  return (
    <>
      {/* Three.js canvas mount point */}
      <div ref={containerRef} className="orb-root" />

      {/* Cinematic overlays */}
      <div className="overlay-vignette" />
      <div className="overlay-grain" />
      <div className="overlay-scanlines" />

      {/* Title + AI response */}
      <div className="hud hud-title">U.L.T.R.O.N.</div>
      {aiText && <div className="hud ai-response">{aiText}</div>}

      {/* Voice status — top right */}
      <div className={`hud voice-status voice-status--${voiceState}`}>
        <span className="voice-dot" />
        {VOICE_LABEL[voiceState]}
      </div>

      {/* Voice command toast — top center */}
      {toast && (
        <div key={toast.id} className="voice-toast">
          {toast.text}
        </div>
      )}

      {/* Keyboard / gesture hint — bottom left */}
      <div className="hud hud-hint">
        <div>
          <span className="key">DRAG</span> spin&nbsp;&nbsp;
          <span className="key">SCROLL</span> zoom
        </div>
        {cameraOn ? (
          <div>
            <span className="key">PINCH + MOVE</span> spin&nbsp;&nbsp;
            <span className="key">PINCH BOTH ± SPREAD</span> zoom
          </div>
        ) : (
          <div>
            <span className="key">G</span> gestures&nbsp;&nbsp;
            <span className="key">R</span> reset&nbsp;&nbsp;
            <span className="key">+/−</span> zoom&nbsp;&nbsp;
            <span className="key">🎤 SAY A COMMAND</span>
          </div>
        )}
      </div>

      {/* Controls panel — bottom right */}
      <div className="hud hud-controls">
        {/* Camera preview */}
        <div className={`camera-panel${cameraOn ? " visible" : ""}`}>
          {/* Mirrored preview so it behaves like a mirror */}
          <video ref={videoRef} muted playsInline className="camera-video" />
          <canvas ref={overlayRef} width={208} height={156} className="camera-overlay" />
          <div className="camera-status">
            {status.hands > 0
              ? `${status.hands} HAND${status.hands > 1 ? "S" : ""} · ${MODE_LABEL[status.mode]}`
              : "SHOW HANDS"}
          </div>
        </div>

        {error && <div className="hud-error">{error}</div>}

        <div className="hud-row">
          <button
            type="button"
            className="hud-btn"
            aria-pressed={cameraOn}
            onClick={toggleGestures}
            disabled={camera === "starting"}
          >
            {camera === "starting" ? "INITIALIZING…" : cameraOn ? "GESTURES ON" : "GESTURES OFF"}
          </button>
        </div>
        <div className="hud-row">
          <button
            type="button"
            className="hud-btn"
            onClick={() => sceneRef.current?.zoomIn()}
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className="hud-btn"
            onClick={() => sceneRef.current?.zoomOut()}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className="hud-btn"
            onClick={() => sceneRef.current?.resetView()}
          >
            RESET
          </button>
        </div>
      </div>
    </>
  );
}
