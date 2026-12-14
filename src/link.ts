// Which phone this PC is linked to, and the name the owner gave it. Saved in the app's data folder.
import fs from 'node:fs';
import path from 'node:path';
import type { LinkData, LinkView } from './types';

export class LinkStore {
  private readonly file: string;
  private data: LinkData;

  constructor(dir: string) {
    this.file = path.join(dir, 'link.json');
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.data = { linked: false, name: '', device: '' };
    }
  }

  private save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data), { mode: 0o600 });
  }

  get linked(): boolean {
    return this.data.linked === true;
  }

  // The first phone that connects with the QR code's token becomes the linked phone.
  markLinked(device: string): boolean {
    const first = !this.linked;
    this.data = { linked: true, device, name: first || !this.data.name ? device : this.data.name };
    this.save();
    return first;
  }

  rename(name: string): void {
    const clean = String(name).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!this.linked) throw new Error('No phone is linked.');
    this.data.name = clean || this.data.device;
    this.save();
  }

  clear(): void {
    this.data = { linked: false, name: '', device: '' };
    this.save();
  }

  view(connected: boolean): LinkView {
    return { linked: this.linked, name: this.data.name, device: this.data.device, connected };
  }
}
