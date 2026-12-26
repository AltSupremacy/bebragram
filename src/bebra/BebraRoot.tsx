import { memo, useEffect, useState } from '../lib/teact/teact';
import { withGlobal } from '../global';

import type { ThreadId } from '../types';
import type { BebraWindow } from './runtime';

import { createCallbackManager } from '../util/callbacks';
import { addBebraWindowCallback, startExtensions } from './runtime';

import BebraMediaModal from './BebraMediaModal';
import BebraSettingsModal from './BebraSettingsModal';
import ExtensionModal from './ExtensionModal';

type StateProps = {
  currentUserId?: string;
};

type Screen = { type: 'settings' } | { type: 'media'; chatId: string; threadId: ThreadId };

const screenCallbacks = createCallbackManager<(screen: Screen) => void>();

export function openBebraSettings() {
  screenCallbacks.runCallbacks({ type: 'settings' });
}

export function openBebraMedia(chatId: string, threadId: ThreadId) {
  screenCallbacks.runCallbacks({ type: 'media', chatId, threadId });
}

const BebraRoot = ({ currentUserId }: StateProps) => {
  const [screen, setScreen] = useState<Screen | undefined>();
  const [extensionWindow, setExtensionWindow] = useState<BebraWindow | undefined>();

  useEffect(() => {
    if (currentUserId) void startExtensions(currentUserId);
  }, [currentUserId]);

  useEffect(() => screenCallbacks.addCallback(setScreen), []);
  useEffect(() => addBebraWindowCallback(setExtensionWindow), []);

  const handleClose = () => setScreen(undefined);

  return (
    <>
      {screen?.type === 'settings' && <BebraSettingsModal onClose={handleClose} />}
      {screen?.type === 'media' && (
        <BebraMediaModal
          key={screen.chatId}
          chatId={screen.chatId}
          threadId={screen.threadId}
          onClose={handleClose}
        />
      )}
      {extensionWindow && <ExtensionModal key={extensionWindow.id} extensionWindow={extensionWindow} />}
    </>
  );
};

export default memo(withGlobal((global): Complete<StateProps> => ({
  currentUserId: global.currentUserId,
}))(BebraRoot));
