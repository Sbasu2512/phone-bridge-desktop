// Mail settings: kept in one small file, synced between devices with shared/settings-sync.ts.
import fs from 'node:fs';
import path from 'node:path';
import { createSynced, mergeSynced, setValue } from '../../shared/settings-sync';
import type { Synced } from '../../shared/settings-sync';
import type { MailSettings } from '../types';

export const DEFAULTS: MailSettings = {
  runInBackground: true,
  notifications: true,
  pollMinutes: 5,
  darkEmails: 'auto',
  remoteImages: false,
  startAtLogin: false,
  density: 'comfortable',
};

export class SettingsStore {
  private state: Synced<MailSettings>;
  private readonly file: string;

  constructor(dir: string) {
    this.file = path.join(dir, 'mail-settings.json');
    this.state = createSynced(DEFAULTS);
    try {
      this.state = mergeSynced(this.state, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      /* first run */
    }
  }

  get(): MailSettings {
    return { ...this.state.values };
  }

  set<K extends keyof MailSettings>(key: K, value: MailSettings[K]): MailSettings {
    if (!(key in DEFAULTS) || typeof value !== typeof DEFAULTS[key]) throw new Error('Unknown setting.');
    if (key === 'pollMinutes') value = Math.min(60, Math.max(1, Math.round(Number(value)))) as MailSettings[K];
    this.state = setValue(this.state, key, value);
    fs.writeFileSync(this.file, JSON.stringify(this.state), { mode: 0o600 });
    return this.get();
  }

  /** What to send to another device. */
  export(): Synced<MailSettings> {
    return this.state;
  }

  /** Take in what another device sent; newer changes win. */
  import(remote: Partial<Synced<MailSettings>>): MailSettings {
    this.state = mergeSynced(this.state, remote);
    fs.writeFileSync(this.file, JSON.stringify(this.state), { mode: 0o600 });
    return this.get();
  }
}
