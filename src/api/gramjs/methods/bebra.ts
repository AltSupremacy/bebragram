import type { BebraGhostSettings } from '../../types/misc';
import type { ApiChat } from '../../types';
import type { ThreadId } from '../../../types';

import { DEFAULT_PRIMITIVES } from '../gramjsBuilders';
import { Api as GramJs } from '../../../lib/gramjs';
import { FloodWaitError, RPCError } from '../../../lib/gramjs/errors';
import BinaryReader from '../../../lib/gramjs/extensions/BinaryReader';

import { setGhostSettings } from '../../../bebra/ghost';
import makeTl, { type TlObject } from '../../../bebra/tl';
import { MAIN_THREAD_ID } from '../../types';
import { buildApiMessage } from '../apiBuilders/messages';
import { buildApiPeerId } from '../apiBuilders/peers';
import { buildInputPeer } from '../gramjsBuilders';
import { sendApiUpdate } from '../updates/apiUpdateEmitter';
import { getClient, handleGramJsUpdate, invokeRequest } from './client';

export type BebraMediaType = 'video' | 'photo' | 'gif' | 'documents' | 'audio' | 'voice' | 'links';

const UPDATES = new Set(['updates', 'updatesCombined', 'updateShort']);
const PAGE_SIZE = 100;

let codecPromise: Promise<ReturnType<typeof makeTl>> | undefined;

function loadCodec() {
  codecPromise ??= import('../../../lib/gramjs/tl/static/api.tl?raw').then((module) => makeTl(module.default));
  return codecPromise;
}

// Any request to Telegram written like in the docs, the same as `bebra.invoke` in BebraGram for Windows
export async function bebraInvoke({ method, params }: { method: string; params: Record<string, any> }) {
  try {
    const codec = await loadCodec();
    const data = codec.encodeMethod(method, params);
    const request = {
      classType: 'request',
      className: method,
      getBytes: () => data,
      readResult: (reader: BinaryReader) => reader.getBuffer().slice(reader.tellPosition()),
    } as unknown as GramJs.AnyRequest;

    const bytes = await getClient().invoke(request) as unknown as Uint8Array;
    const result = codec.decodeResult(method, params, bytes);
    if (UPDATES.has(result?._)) handleGramJsUpdate(new BinaryReader(bytes).tgReadObject());
    reportRemoval(method, params);

    return { result };
  } catch (err: any) {
    return {
      error: err instanceof FloodWaitError ? `FLOOD_WAIT_${err.seconds}`
        : err instanceof RPCError ? err.errorMessage : String(err?.message || err),
    };
  }
}

// The server does not send an update about changes made by this very session
export async function bebraApplyUpdate({ update }: { update: TlObject }) {
  const codec = await loadCodec();
  handleGramJsUpdate(new BinaryReader(codec.encode('Update', update)).tgReadObject());
}

export function bebraSetGhost(settings: BebraGhostSettings) {
  setGhostSettings(settings);
  if (settings.noOnline) void invokeRequest(new GramJs.account.UpdateStatus({ offline: true }));
}

export async function bebraFetchMedia({ chat, threadId, type, offsetId }: {
  chat: ApiChat;
  threadId?: ThreadId;
  type: BebraMediaType;
  offsetId: number;
}) {
  const result = await invokeRequest(new GramJs.messages.Search({
    peer: buildInputPeer(chat.id, chat.accessHash),
    topMsgId: threadId && threadId !== MAIN_THREAD_ID ? Number(threadId) : undefined,
    filter: buildFilter(type),
    q: DEFAULT_PRIMITIVES.STRING,
    minDate: DEFAULT_PRIMITIVES.INT,
    maxDate: DEFAULT_PRIMITIVES.INT,
    maxId: DEFAULT_PRIMITIVES.INT,
    minId: DEFAULT_PRIMITIVES.INT,
    hash: DEFAULT_PRIMITIVES.BIGINT,
    addOffset: DEFAULT_PRIMITIVES.INT,
    offsetId,
    limit: PAGE_SIZE,
  }));
  if (!result || !('messages' in result)) return undefined;

  return {
    messages: result.messages.map(buildApiMessage).filter(Boolean),
    totalCount: 'count' in result ? result.count : result.messages.length,
    nextOffsetId: 'count' in result && result.messages.length
      ? Math.min(...result.messages.map(({ id }) => id)) : undefined,
  };
}

function buildFilter(type: BebraMediaType) {
  switch (type) {
    case 'video': return new GramJs.InputMessagesFilterVideo();
    case 'photo': return new GramJs.InputMessagesFilterPhotos();
    case 'gif': return new GramJs.InputMessagesFilterGif();
    case 'documents': return new GramJs.InputMessagesFilterDocument();
    case 'audio': return new GramJs.InputMessagesFilterMusic();
    case 'voice': return new GramJs.InputMessagesFilterRoundVoice();
    case 'links': return new GramJs.InputMessagesFilterUrl();
  }
}

function reportRemoval(method: string, params: Record<string, any>) {
  if (method === 'channels.deleteMessages') {
    sendApiUpdate({
      '@type': 'deleteMessages',
      ids: params.id,
      chatId: buildApiPeerId(BigInt(params.channel.channel_id), 'channel'),
    });
  } else if (method === 'messages.deleteMessages') {
    sendApiUpdate({ '@type': 'deleteMessages', ids: params.id });
  } else if (method === 'messages.deleteHistory') {
    const { user_id: userId, chat_id: chatId } = params.peer;
    sendApiUpdate({
      '@type': 'deleteHistory',
      chatId: userId ? buildApiPeerId(BigInt(userId), 'user') : buildApiPeerId(BigInt(chatId), 'chat'),
    });
  }
}
