import type { BebraGhostSettings } from '../api/types/misc';

import { createCallbackManager } from '../util/callbacks';

const STORAGE_KEY = 'bebra-settings';

export type BebraSettings = BebraGhostSettings & {
  shouldKeepDeleted?: boolean;
};

const callbacks = createCallbackManager();
let settings: BebraSettings = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');

export const addBebraSettingsCallback = callbacks.addCallback;

export function getBebraSettings() {
  return settings;
}

export function setBebraSettings(update: Partial<BebraSettings>) {
  settings = { ...settings, ...update };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  callbacks.runCallbacks();
}
