// Settings that follow the user between devices. Each value carries the time it was last changed and the
// newest change wins, key by key, so two devices that edited different settings both keep their edits.
// Secrets (passwords, keys) are never part of this: every device signs in for itself.
export type Synced<T extends Record<string, unknown>> = { values: T; stamps: Record<keyof T, number> };

export function createSynced<T extends Record<string, unknown>>(defaults: T, now = 0): Synced<T> {
  const stamps = {} as Record<keyof T, number>;
  for (const key of Object.keys(defaults) as (keyof T)[]) stamps[key] = now;
  return { values: { ...defaults }, stamps };
}

export function setValue<T extends Record<string, unknown>>(state: Synced<T>, key: keyof T, value: T[keyof T], now = Date.now()): Synced<T> {
  return { values: { ...state.values, [key]: value }, stamps: { ...state.stamps, [key]: now } };
}

/** Merge what another device sent. Unknown keys are ignored, so a newer app cannot break an older one. */
export function mergeSynced<T extends Record<string, unknown>>(local: Synced<T>, remote: Partial<Synced<T>>): Synced<T> {
  const values = { ...local.values };
  const stamps = { ...local.stamps };
  for (const key of Object.keys(local.values) as (keyof T)[]) {
    const theirs = remote.stamps?.[key];
    if (typeof theirs === 'number' && theirs > stamps[key] && remote.values && key in remote.values) {
      values[key] = remote.values[key] as T[keyof T];
      stamps[key] = theirs;
    }
  }
  return { values, stamps };
}
