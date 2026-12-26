import { get, set } from 'idb-keyval';

import type { ApiMessage } from '../api/types';
import type { TlObject } from './tl';

import { createCallbackManager } from '../util/callbacks';
import { pause } from '../util/schedulers';
import { callApi } from '../api/gramjs';

export type BebraExtension = {
  id: string;
  title: string;
  icon: 'delete' | 'video';
  load: () => Promise<{ default: (bebra: any) => void }>;
};

export type BebraWindow = {
  id: string;
  title: string;
  file: string;
  onMessage: (data: any) => void;
  onClose?: NoneToVoidFunction;
};

type Listener = (data: any) => void;

const UPDATES_INTERVAL = 300;

export const EXTENSIONS: BebraExtension[] = [{
  id: 'chistka-chatov',
  title: 'Чистка чатов',
  icon: 'delete',
  load: () => import('./extensions/chistka-chatov'),
}, {
  id: 'sortirovschik',
  title: 'Сортировщик видео',
  icon: 'video',
  load: () => import('./extensions/sortirovschik'),
}];

const menuHandlers = new Map<string, NoneToVoidFunction>();
const messageListeners = createCallbackManager<Listener>();
const windowCallbacks = createCallbackManager<(newWindow?: BebraWindow) => void>();

let startPromise: Promise<unknown> | undefined;
let currentWindow: BebraWindow | undefined;
let postToPage: Listener | undefined;
let waitingForPage: any[] = [];

export const addBebraWindowCallback = windowCallbacks.addCallback;

export function startExtensions(userId: string) {
  startPromise ??= Promise.all(EXTENSIONS.map(async (extension) => {
    const [module, bebra] = await Promise.all([extension.load(), createBebra(extension.id, userId)]);
    module.default(bebra);
  }));
  return startPromise;
}

export async function openExtension(id: string) {
  await startPromise;
  menuHandlers.get(id)?.();
}

export function closeExtensionWindow() {
  const { onClose } = currentWindow || {};
  currentWindow = undefined;
  postToPage = undefined;
  waitingForPage = [];
  windowCallbacks.runCallbacks(undefined);
  onClose?.();
}

export function connectPage(post: Listener) {
  postToPage = post;
  waitingForPage.splice(0).forEach(post);
}

export function reportNewMessage(message: Partial<ApiMessage>) {
  if (!messageListeners.hasCallbacks() || !message.chatId) return;
  messageListeners.runCallbacks({
    id: message.id,
    chatId: Number(message.chatId),
    media: message.content?.video && !message.content.video.isGif ? { type: 'video' } : undefined,
  });
}

async function invoke(method: string, params: Record<string, any> = {}) {
  const response = await callApi('bebraInvoke', { method, params });
  if (!response) throw new Error('Нет связи с Telegram');
  if (response.error) throw new Error(response.error);
  return response.result;
}

// The part of `bebra.*` from BebraGram for Windows that makes sense in a browser
async function createBebra(id: string, userId: string) {
  const storageKey = `bebra-${userId}-${id}`;
  const files: Record<string, string> = await get(storageKey) || {};
  const stored = () => JSON.parse(localStorage.getItem(storageKey) || '{}');

  return {
    invoke,
    sleep: pause,
    // eslint-disable-next-line no-console
    error: (error: unknown) => console.error(`[${id}]`, error),
    menu: {
      main: (title: string, onClick: NoneToVoidFunction) => { menuHandlers.set(id, onClick); },
    },
    on: (event: 'message', listener: Listener) => messageListeners.addCallback(listener),
    hook: { updates: applyExtraUpdates },
    storage: {
      get: (key: string, fallback?: unknown) => stored()[key] ?? fallback,
      set: (key: string, value: unknown) => {
        localStorage.setItem(storageKey, JSON.stringify({ ...stored(), [key]: value }));
      },
    },
    files: {
      read: (name: string) => files[name],
      write: (name: string, text: string) => {
        files[name] = text;
        void set(storageKey, files);
      },
    },
    window: (options: Omit<BebraWindow, 'id'>) => openWindow({ ...options, id }),
  };
}

// On Windows extensions add their own news to real updates, here they are collected until the hook is removed
function applyExtraUpdates(hook: (updates: TlObject) => { updates: TlObject[] } | undefined) {
  const interval = window.setInterval(() => {
    hook({ _: 'updateShort', date: 0 })?.updates.filter(Boolean).forEach((update) => {
      void callApi('bebraApplyUpdate', { update });
    });
  }, UPDATES_INTERVAL);
  return () => window.clearInterval(interval);
}

function openWindow(newWindow: BebraWindow) {
  if (currentWindow) closeExtensionWindow();
  currentWindow = newWindow;
  windowCallbacks.runCallbacks(newWindow);

  const checkOpen = () => {
    if (currentWindow !== newWindow) throw new Error('Окно закрыто');
  };

  return {
    post: (data: unknown) => {
      checkOpen();
      if (postToPage) postToPage(data);
      else waitingForPage.push(data);
    },
    set: checkOpen,
  };
}
