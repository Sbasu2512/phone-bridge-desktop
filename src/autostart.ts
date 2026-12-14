// "Start when I log in" on Linux: a desktop entry in ~/.config/autostart. Starts hidden in the tray.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function setAutostart(on: boolean, exec = process.env.APPIMAGE || process.execPath): void {
  if (process.platform !== 'linux') return;
  const file = path.join(os.homedir(), '.config', 'autostart', 'phonebridge.desktop');
  try {
    if (!on) return void fs.rmSync(file, { force: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=PhoneBridge\nExec="${exec}" --hidden\nX-GNOME-Autostart-enabled=true\nTerminal=false\n`);
  } catch {
    /* a read-only home folder must not stop the app */
  }
}
