import { useEffect, useRef } from '../lib/teact/teact';

import type { BebraWindow } from './runtime';

import { closeExtensionWindow, connectPage } from './runtime';

import useLastCallback from '../hooks/useLastCallback';

import Modal from '../components/ui/Modal';

import styles from './Bebra.module.scss';

type OwnProps = {
  extensionWindow: BebraWindow;
};

const ExtensionModal = ({ extensionWindow }: OwnProps) => {
  const ref = useRef<HTMLIFrameElement>();

  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || e.origin !== window.location.origin) return;
      if (e.data && 'bebra' in e.data) extensionWindow.onMessage(e.data.bebra);
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [extensionWindow]);

  const handleLoad = useLastCallback(() => {
    connectPage((data) => ref.current?.contentWindow?.postMessage({ bebra: data }, window.location.origin));
  });

  return (
    <Modal
      isOpen
      title={extensionWindow.title}
      hasCloseButton
      className={styles.root}
      contentClassName={styles.frameContent}
      onClose={closeExtensionWindow}
    >
      <iframe
        ref={ref}
        src={`./bebra/${extensionWindow.id}/${extensionWindow.file}`}
        title={extensionWindow.title}
        className={styles.frame}
        onLoad={handleLoad}
      />
    </Modal>
  );
};

export default ExtensionModal;
