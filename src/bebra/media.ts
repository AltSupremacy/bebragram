import type { ApiMessage, ApiPeer } from '../api/types';
import type { TlObject } from './tl';

import { isChannelId, isUserId } from '../util/entities/ids';
import { pause } from '../util/schedulers';
import { callApi } from '../api/gramjs';

export type SortKey = 'date' | 'duration' | 'size';
export type DurationFilter = keyof typeof DURATIONS;
type Progress = (text: string) => void;

const DURATIONS = {
  all: [0, Infinity],
  short: [0, 60],
  medium: [60, 180],
  long: [180, Infinity],
} as const;
const CHANNEL_ID_BASE = 10n ** 12n;
const PART_SIZE = 100;
const ALBUM_SIZE = 10;
const PART_PAUSE = 3000;
const LONGEST_WAIT = 300;
const RANDOM_PART = 2 ** 32;

export function getMediaInfo({ date, content }: ApiMessage) {
  const {
    video, photo, document, audio, voice,
  } = content;
  return {
    date,
    duration: video?.duration || audio?.duration || voice?.duration || 0,
    size: video?.size || document?.size || audio?.size || voice?.size || 0,
    isSpoiler: Boolean(video?.isSpoiler || photo?.isSpoiler),
    isClosed: Boolean(content.ttlSeconds),
  };
}

export function sortMedia(messages: ApiMessage[], key: SortKey, isAscending: boolean, filter: DurationFilter) {
  const [from, to] = DURATIONS[filter];
  return messages
    .map((message) => ({ message, info: getMediaInfo(message) }))
    .filter(({ info }) => filter === 'all' || (info.duration > 0 && info.duration >= from && info.duration < to))
    .sort((a, b) => {
      const [x, y] = [a.info[key], b.info[key]];
      if (x > 0 !== y > 0) return x > 0 ? -1 : 1;
      return (isAscending ? x - y : y - x) || b.message.id - a.message.id;
    })
    .map(({ message }) => message);
}

export function splitForSending(messages: ApiMessage[], isClean: boolean) {
  const parts: ApiMessage[][] = [];
  messages.forEach((message) => {
    const part = parts[parts.length - 1];
    const last = part?.[part.length - 1];
    const isSpoiler = isClean && getMediaInfo(message).isSpoiler;
    const canJoin = last && isSpoiler === (isClean && getMediaInfo(last).isSpoiler) && (isSpoiler
      ? message.groupedId && message.groupedId === last.groupedId && part.length < ALBUM_SIZE
      : part.length < PART_SIZE);
    if (canJoin) part.push(message);
    else parts.push([message]);
  });
  return parts;
}

export async function sendMedia({
  from, to, messages, isClean, onProgress, getIsStopped,
}: {
  from: ApiPeer; to: ApiPeer; messages: ApiMessage[]; isClean: boolean;
  onProgress: Progress; getIsStopped: () => boolean;
}) {
  let sentCount = 0;
  for (const part of splitForSending(messages, isClean)) {
    if (sentCount) await pause(PART_PAUSE);
    if (getIsStopped()) break;
    onProgress(`Пересылаю: ${sentCount} из ${messages.length}`);
    if (isClean && getMediaInfo(part[0]).isSpoiler) {
      sentCount += await sendWithoutSpoiler(from, to, part, onProgress);
    } else {
      await invoke('messages.forwardMessages', {
        silent: true,
        drop_author: isClean,
        drop_media_captions: isClean,
        from_peer: buildPeer(from),
        id: part.map(({ id }) => id),
        random_id: part.map(buildRandomId),
        to_peer: buildPeer(to),
      }, onProgress);
      sentCount += part.length;
    }
  }
  return sentCount;
}

export async function deleteMedia(
  chat: ApiPeer, messages: ApiMessage[], onProgress: Progress, getIsStopped: () => boolean,
) {
  let deletedCount = 0;
  for (let from = 0; from < messages.length; from += PART_SIZE) {
    if (from) await pause(PART_PAUSE);
    if (getIsStopped()) break;
    onProgress(`Удаляю: ${deletedCount} из ${messages.length}`);
    const id = messages.slice(from, from + PART_SIZE).map((message) => message.id);
    await (isChannelId(chat.id)
      ? invoke('channels.deleteMessages', { channel: buildChannel(chat), id }, onProgress)
      : invoke('messages.deleteMessages', { id }, onProgress));
    deletedCount += id.length;
  }
  return deletedCount;
}

export async function invoke(method: string, params: Record<string, any>, onProgress?: Progress): Promise<any> {
  const response = await callApi('bebraInvoke', { method, params });
  const wait = Number(/^FLOOD_WAIT_(\d+)/.exec(response?.error || '')?.[1] || 0);
  if (wait && wait <= LONGEST_WAIT) {
    onProgress?.(`Telegram просит подождать ${wait} с`);
    await pause((wait + 1) * 1000);
    return invoke(method, params, onProgress);
  }
  if (!response || response.error) throw new Error(response?.error || 'Нет связи с Telegram');
  return response.result;
}

// A forwarded message keeps its spoiler, so the same file is sent as a new message. Nothing is downloaded.
async function sendWithoutSpoiler(from: ApiPeer, to: ApiPeer, part: ApiMessage[], onProgress: Progress) {
  const id = part.map((message) => ({ _: 'inputMessageID', id: message.id }));
  // File references expire quickly, so the messages are requested again
  const { messages } = await (isChannelId(from.id)
    ? invoke('channels.getMessages', { channel: buildChannel(from), id }, onProgress)
    : invoke('messages.getMessages', { id }, onProgress));
  const media = part
    .map((message) => messages.find((found: TlObject) => found.id === message.id))
    .filter((message) => message?.media && !message.noforwards && !message.media.ttl_seconds)
    .map((message) => (message.media.photo
      ? { _: 'inputMediaPhoto', id: buildFile('inputPhoto', message.media.photo) }
      : { _: 'inputMediaDocument', id: buildFile('inputDocument', message.media.document) }));
  const common = { silent: true, peer: buildPeer(to) };

  if (media.length === 1) {
    await invoke('messages.sendMedia', {
      ...common, media: media[0], message: '', random_id: buildRandomId(),
    }, onProgress);
  } else if (media.length) {
    await invoke('messages.sendMultiMedia', {
      ...common,
      multi_media: media.map((item) => ({
        _: 'inputSingleMedia', media: item, random_id: buildRandomId(), message: '',
      })),
    }, onProgress);
  }
  return media.length;
}

function buildPeer(peer: ApiPeer): TlObject {
  if (isUserId(peer.id)) {
    return { _: 'inputPeerUser', user_id: peer.id, access_hash: peer.accessHash || 0 };
  }
  return isChannelId(peer.id)
    ? { ...buildChannel(peer), _: 'inputPeerChannel' }
    : { _: 'inputPeerChat', chat_id: String(-BigInt(peer.id)) };
}

function buildChannel(peer: ApiPeer): TlObject {
  return {
    _: 'inputChannel',
    channel_id: String(-BigInt(peer.id) - CHANNEL_ID_BASE),
    access_hash: peer.accessHash || 0,
  };
}

function buildFile(name: string, { id, access_hash, file_reference }: TlObject) {
  return { _: name, id, access_hash, file_reference };
}

function buildRandomId() {
  const getPart = () => BigInt(Math.floor(Math.random() * RANDOM_PART));
  return BigInt.asIntN(64, getPart() << 32n | getPart());
}
