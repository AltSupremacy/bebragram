import type { BebraGhostSettings } from '../api/types/misc';

import { Api as GramJs } from '../lib/gramjs';

let settings: BebraGhostSettings = {};

export function setGhostSettings(newSettings: BebraGhostSettings = {}) {
  settings = newSettings;
}

export function isHiddenByGhost(request: GramJs.AnyRequest) {
  if (settings.noOnline && request instanceof GramJs.account.UpdateStatus) return !request.offline;
  if (settings.noTyping && request instanceof GramJs.messages.SetTyping) return true;

  return Boolean(settings.noRead) && (
    request instanceof GramJs.channels.ReadHistory
    || request instanceof GramJs.messages.ReadHistory
    || request instanceof GramJs.channels.ReadMessageContents
    || request instanceof GramJs.messages.ReadMessageContents
    || request instanceof GramJs.messages.ReadDiscussion
  );
}
