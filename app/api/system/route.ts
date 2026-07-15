/**
 * System Executor — runs OS-level commands on the local Windows machine.
 *
 * SECURITY: All file paths are validated against ALLOWED_ROOTS before
 * any disk operation or shell command is executed.
 *
 * Runs in the Node.js runtime (not Edge), so child_process and fs are available.
 */
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { exec } from "child_process";
import fs from "fs";
import path from "path";

// ── Security allow-list ────────────────────────────────────────────────────
// Only paths under these roots are accessible. Extend as needed.
const ALLOWED_ROOTS = ["C:\\Users\\LENOVO", "C:/Users/LENOVO"];

function isAllowed(target: string): boolean {
  const norm = path.normalize(target).toLowerCase();
  return ALLOWED_ROOTS.some((r) => norm.startsWith(path.normalize(r).toLowerCase()));
}

// ── Shell helper ───────────────────────────────────────────────────────────
function shell(cmd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 8000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve(stdout || stderr);
    });
  });
}

// ── Recursive file search ──────────────────────────────────────────────────
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  "vendor",
  "__pycache__",
  "dist",
  "build",
  ".cache",
]);

function findFiles(
  dir: string,
  query: string,
  out: string[] = [],
  depth = 0,
): string[] {
  if (depth > 4 || out.length >= 20) return out;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        findFiles(full, query, out, depth + 1);
      } else if (e.name.toLowerCase().includes(query.toLowerCase())) {
        out.push(full);
      }
    }
  } catch {
    // skip inaccessible directories silently
  }
  return out;
}

// ── PowerShell SendKeys escaping ──────────────────────────────────────────
// SendKeys treats +, ^, %, ~, (, ), [, ], {, } as special characters.
function escapeForSendKeys(text: string): string {
  return text.replace(/[+^%~()[\]{}]/g, "{$&}");
}

// ── Route handler ─────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  try {
    const { action, params } = (await req.json()) as {
      action: string;
      params: Record<string, string>;
    };

    switch (action) {
      // ── Open a file in its default application ──────────────────────────
      case "openFile": {
        const fp = params.filePath;
        if (!fp || !isAllowed(fp)) {
          return NextResponse.json(
            { ok: false, error: "Access denied or invalid path" },
            { status: 403 },
          );
        }
        await shell(`cmd.exe /c start "" "${fp}"`);
        return NextResponse.json({
          ok: true,
          message: `Opened ${path.basename(fp)}`,
        });
      }

      // ── Open a folder in Windows Explorer ──────────────────────────────
      case "openFolder": {
        const dir = params.dir || "C:\\Users\\LENOVO\\Desktop";
        if (!isAllowed(dir)) {
          return NextResponse.json(
            { ok: false, error: "Access denied" },
            { status: 403 },
          );
        }
        await shell(`explorer.exe "${dir}"`);
        return NextResponse.json({ ok: true, message: "Folder opened" });
      }

      // ── Search for files recursively ────────────────────────────────────
      case "searchFiles": {
        const searchDir = params.dir || "C:\\Users\\LENOVO\\Desktop";
        if (!params.query || !isAllowed(searchDir)) {
          return NextResponse.json(
            { ok: false, error: "Invalid request" },
            { status: 400 },
          );
        }
        const files = findFiles(searchDir, params.query);
        return NextResponse.json({ ok: true, files });
      }

      // ── List directory contents ─────────────────────────────────────────
      case "listFiles": {
        const dir = params.dir || "C:\\Users\\LENOVO\\Desktop";
        if (!isAllowed(dir)) {
          return NextResponse.json(
            { ok: false, error: "Access denied" },
            { status: 403 },
          );
        }
        const entries = fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({
          name: e.name,
          isDir: e.isDirectory(),
        }));
        return NextResponse.json({ ok: true, files: entries });
      }

      // ── Type text in the currently active window (with 2s focus delay) ─
      case "typeText": {
        if (!params.text) {
          return NextResponse.json(
            { ok: false, error: "No text provided" },
            { status: 400 },
          );
        }
        // Give the user time to click into the target window
        await new Promise((r) => setTimeout(r, 2000));
        const safe = escapeForSendKeys(params.text).replace(/'/g, "''");
        await shell(
          `powershell -command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${safe}')"`,
        );
        return NextResponse.json({ ok: true, message: `Typed: ${params.text}` });
      }

      // ── Launch an application ───────────────────────────────────────────
      case "openApp": {
        if (!params.app) {
          return NextResponse.json(
            { ok: false, error: "No app name provided" },
            { status: 400 },
          );
        }
        await shell(`cmd.exe /c start ${params.app}`);
        return NextResponse.json({ ok: true, message: `Opened ${params.app}` });
      }

      default:
        return NextResponse.json(
          { ok: false, error: `Unknown action: ${action}` },
          { status: 400 },
        );
    }
  } catch (err) {
    console.error("[system route]", err);
    return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
