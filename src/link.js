// Which phone this PC is linked to, and the name the owner gave it. Saved in the app's data folder.
const fs = require('node:fs');
const path = require('node:path');

class LinkStore {
  constructor(dir) {
    this.file = path.join(dir, 'link.json');
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      this.data = { linked: false, name: '', device: '' };
    }
  }

  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.data), { mode: 0o600 });
  }

  get linked() {
    return this.data.linked === true;
  }

  // The first phone that connects with the QR code's token becomes the linked phone.
  markLinked(device) {
    const first = !this.linked;
    this.data = { linked: true, device, name: first || !this.data.name ? device : this.data.name };
    this.save();
    return first;
  }

  rename(name) {
    const clean = String(name).replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!this.linked) throw new Error('No phone is linked.');
    this.data.name = clean || this.data.device;
    this.save();
  }

  clear() {
    this.data = { linked: false, name: '', device: '' };
    this.save();
  }

  view(connected) {
    return { linked: this.linked, name: this.data.name, device: this.data.device, connected };
  }
}

module.exports = { LinkStore };
