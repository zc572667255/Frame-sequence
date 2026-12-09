// Native dialogs and file reveal. The browser cannot return absolute local paths.
import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { httpError } from "./projects.js";

const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";
const runFile = promisify(execFile);

async function pickOnMac(kind, title, start) {
  const dir = typeof start === "string" && start ? path.resolve(start) : "";
  const initial = dir && (await stat(dir).catch(() => null))?.isDirectory() ? dir : "";
  // Pass dialog labels and paths as arguments so quotes and spaces stay literal.
  const script = `on run {kind, dialogTitle, startPath}
    set startFolder to path to home folder
    if startPath is not "" then
      try
        set startFolder to (POSIX file startPath) as alias
      end try
    end if
    activate
    try
      if kind is "folder" then
        set chosen to choose folder with prompt dialogTitle default location startFolder
      else
        set chosen to choose file with prompt dialogTitle of type {"gtproj"} default location startFolder
      end if
      return POSIX path of chosen
    on error number -128
      return ""
    end try
  end run`;
  const { stdout } = await runFile("/usr/bin/osascript", ["-e", script, "--", kind, title, initial]);
  const selected = stdout.replace(/\n$/, "");
  return selected ? path.resolve(selected) : null;
}

// single-quoted PowerShell literal
const psStr = (s) => "'" + String(s || "").replace(/'/g, "''") + "'";

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    // -EncodedCommand sidesteps every quoting problem with Chinese paths
    const prelude = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n"
      + "Add-Type -AssemblyName System.Windows.Forms\n"
      + "[System.Windows.Forms.Application]::EnableVisualStyles()\n"
      // an invisible top-most owner keeps the dialog in front of the browser
      + "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }\n";
    const encoded = Buffer.from(prelude + script, "utf16le").toString("base64");
    const ps = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true });
    let out = "", err = "";
    ps.stdout.on("data", (d) => { out += d.toString("utf8"); });
    ps.stderr.on("data", (d) => { err += d.toString("utf8"); });
    ps.on("error", reject);
    ps.on("close", (code) => {
      if (code !== 0) reject(new Error(err.trim() || "PowerShell 退出码 " + code));
      else resolve(out.replace(/^﻿/, "").trim());
    });
  });
}

export async function pickFolder(title, start) {
  if (isMac) return pickOnMac("folder", String(title || "选择文件夹"), start);
  if (!isWin) throw httpError(501, "当前系统不支持文件夹选择窗口，请直接输入路径");
  const path = await runPowerShell(
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog\n"
    + "$d.Description = " + psStr(title || "选择文件夹") + "\n"
    + "$d.ShowNewFolderButton = $true\n"
    + (start ? "$d.SelectedPath = " + psStr(start) + "\n" : "")
    + "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }\n",
  );
  return path || null;
}

export async function pickProjectFile(start) {
  if (isMac) return pickOnMac("project", "打开光台项目", start);
  if (!isWin) throw httpError(501, "当前系统不支持文件选择窗口，请直接输入路径");
  const path = await runPowerShell(
    "$d = New-Object System.Windows.Forms.OpenFileDialog\n"
    + "$d.Title = '打开光台项目'\n"
    + "$d.Filter = '光台项目 (*.gtproj)|*.gtproj'\n"
    + (start ? "$d.InitialDirectory = " + psStr(start) + "\n" : "")
    + "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.FileName }\n",
  );
  return path || null;
}

export async function reveal(file) {
  if (isMac) return runFile("/usr/bin/open", ["-R", file]);
  if (isWin) spawn("explorer.exe", ["/select,", file], { detached: true, stdio: "ignore" }).unref();
  else spawn("xdg-open", [file], { detached: true, stdio: "ignore" }).unref();
}
