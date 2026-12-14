// The icon in the system tray / menu bar: shows unread mail, opens the app, checks mail now.
import { Menu, Tray, nativeImage } from 'electron';

export type TrayActions = { open(): void; compose(): void; check(): void; quit(): void };

export function createTray(iconPath: string, actions: TrayActions): { setUnread(n: number): void; destroy(): void } | null {
  let tray: Tray;
  try {
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 22, height: 22 }));
  } catch {
    return null; // no tray on this desktop (GNOME needs the AppIndicator extension)
  }
  const build = (n: number) => Menu.buildFromTemplate([
    { label: n > 0 ? `${n} unread` : 'No unread mail', enabled: false },
    { type: 'separator' },
    { label: 'Open PhoneBridge', click: actions.open },
    { label: 'New message', click: actions.compose },
    { label: 'Check mail now', click: actions.check },
    { type: 'separator' },
    { label: 'Quit', click: actions.quit },
  ]);
  const setUnread = (n: number): void => {
    tray.setToolTip(n > 0 ? `PhoneBridge: ${n} unread` : 'PhoneBridge');
    tray.setContextMenu(build(n));
    tray.setTitle?.(n > 0 ? String(n) : ''); // macOS shows this next to the icon
  };
  tray.on('click', actions.open);
  setUnread(0);
  return { setUnread, destroy: () => tray.destroy() };
}
