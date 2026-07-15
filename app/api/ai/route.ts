import { NextRequest, NextResponse } from "next/server";

/**
 * AI Brain — receives a voice transcript, returns a structured action.
 *
 * Uses Google Gemini via REST (no extra packages needed).
 * Falls back to a basic keyword parser if GEMINI_API_KEY is not set.
 *
 * To enable AI: add  GEMINI_API_KEY=your_key  to .env.local
 * Get a free key at https://aistudio.google.com/apikey
 */

const SYSTEM_PROMPT = `You are ULTRON, an AI desktop assistant embedded in a holographic orb UI.
The user is on Windows. Parse their voice command and return a SINGLE JSON action object.

Available actions:
- orbZoomIn      — zoom the orb camera in
- orbZoomOut     — zoom the orb camera out
- orbReset       — reset the orb to default view
- orbGesturesOn  — enable webcam hand-gesture control
- orbGesturesOff — disable webcam hand-gesture control
- openFile       — params: { filePath: string }  open a file in its default app
- openFolder     — params: { dir: string }        open a folder in Windows Explorer
- searchFiles    — params: { query: string, dir: string }  find files matching query
- listFiles      — params: { dir: string }        list directory contents
- typeText       — params: { text: string }       type text (2s delay, then SendKeys)
- openApp        — params: { app: string }        launch an app by name (e.g. notepad, code)
- speak          — params: { text: string }       respond in speech when unsure

Common Windows paths:
  Desktop   → C:/Users/LENOVO/Desktop
  Documents → C:/Users/LENOVO/Documents
  Downloads → C:/Users/LENOVO/Downloads
  Project   → C:/Users/LENOVO/Desktop/Ultron

Rules:
- Respond with ONLY a valid JSON object. No markdown, no explanation, no code fences.
- Format: { "action": "actionName", "params": { ... } }
- If no params are needed: { "action": "orbZoomIn", "params": {} }
- If unsure, use the "speak" action to respond conversationally.`;

export async function POST(req: NextRequest) {
  try {
    const { transcript } = (await req.json()) as { transcript: string };
    const apiKey = process.env.GEMINI_API_KEY;

    // ── Fallback: no API key — use keyword parser ─────────────────────────
    if (!apiKey) {
      return NextResponse.json(basicParse(transcript));
    }

    // ── Gemini REST call ──────────────────────────────────────────────────
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `${SYSTEM_PROMPT}\n\nUser said: "${transcript}"`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 256,
          },
        }),
      },
    );

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[AI] Gemini returned ${res.status}: ${errText}`);
      return NextResponse.json(basicParse(transcript, true));
    }

    const data = (await res.json()) as {
      candidates?: Array<{ content: { parts: Array<{ text: string }> } }>;
    };
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";

    // Strip markdown code fences if the model wrapped its response
    const cleaned = raw
      .replace(/```json\s*/g, "")
      .replace(/```\s*/g, "")
      .trim();

    const parsed = JSON.parse(cleaned) as {
      action: string;
      params?: Record<string, string>;
    };
    return NextResponse.json(parsed);
  } catch (err) {
    console.error("[AI route]", err);
    return NextResponse.json({
      action: "speak",
      params: { text: "I could not process that command." },
    });
  }
}

// ── Basic keyword parser (no AI key required) ─────────────────────────────
function basicParse(transcript: string, hasKey = false): {
  action: string;
  params: Record<string, string>;
} {
  const t = transcript.toLowerCase();

  if (/zoom in|closer|move in/.test(t)) return { action: "orbZoomIn", params: {} };
  if (/zoom out|further|farther|move out/.test(t)) return { action: "orbZoomOut", params: {} };
  if (/reset|recenter|home|center/.test(t)) return { action: "orbReset", params: {} };
  if (/gesture.*on|camera.*on|start gesture|hand.*on|enable gesture/.test(t))
    return { action: "orbGesturesOn", params: {} };
  if (/gesture.*off|camera.*off|stop gesture|hand.*off|disable gesture/.test(t))
    return { action: "orbGesturesOff", params: {} };

  if (/open desktop|show desktop/.test(t))
    return { action: "openFolder", params: { dir: "C:/Users/LENOVO/Desktop" } };
  if (/open documents/.test(t))
    return { action: "openFolder", params: { dir: "C:/Users/LENOVO/Documents" } };
  if (/open downloads/.test(t))
    return { action: "openFolder", params: { dir: "C:/Users/LENOVO/Downloads" } };
  if (/open project|open ultron/.test(t))
    return { action: "openFolder", params: { dir: "C:/Users/LENOVO/Desktop/Ultron" } };

  // Advanced Local Regex Fallback (works offline/rate-limited)
  const searchMatch = t.match(/(?:find|search for|look for|search) (.+)/);
  if (searchMatch) {
    return {
      action: "searchFiles",
      params: { query: searchMatch[1].trim(), dir: "C:/Users/LENOVO/Desktop/Ultron" },
    };
  }

  return {
    action: "speak",
    params: {
      text: hasKey
        ? "The AI key has quota limits or is rate limited. Falling back to basic local controls."
        : "No Gemini API key configured. Add GEMINI_API_KEY to .env.local to enable full AI commands.",
    },
  };
}
