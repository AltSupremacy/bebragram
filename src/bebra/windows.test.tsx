import assert from 'node:assert';
import { beforeAll, expect, test, vi } from 'vitest';

import type { ApiMessage } from '../api/types';

const calls: [string, any][] = [];
const CHAT_ID = '-1001234567890';

function buildMessage(id: number, duration: number, extra: any = {}): ApiMessage {
  return {
    id, chatId: CHAT_ID, date: 1000 + id, isOutgoing: false, ...extra,
    content: { video: { mediaType: 'video', id: String(id), duration, size: duration * 1000, mimeType: 'video/mp4', fileName: 'a.mp4', ...extra.video } },
  } as unknown as ApiMessage;
}

const MESSAGES = Array.from({ length: 250 }, (_, i) => buildMessage(250 - i, (i % 240) + 1));

vi.mock('../api/gramjs', () => ({
  initApi: () => Promise.resolve(),
  cancelApiProgress: () => undefined,
  callApi: (name: string, args: any) => {
    calls.push([name, args]);
    if (name === 'bebraFetchMedia') {
      const messages = MESSAGES.filter(({ id }) => !args.offsetId || id < args.offsetId).slice(0, 100);
      return Promise.resolve({ messages, totalCount: MESSAGES.length, nextOffsetId: messages.length ? messages[messages.length - 1].id : undefined });
    }
    if (name === 'bebraInvoke') {
      if (args.method === 'channels.getMessages') {
        return Promise.resolve({ result: { messages: args.params.id.map(({ id }: any) => ({ id, media: { document: { id, access_hash: 1, file_reference: [1] } } })) } });
      }
      return Promise.resolve({ result: { _: 'updates' } });
    }
    return Promise.resolve(undefined);
  },
}));
vi.mock('../util/schedulers', async (original) => ({ ...(await original() as any), pause: () => Promise.resolve() }));

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const button = (text: string) => [...document.querySelectorAll('button')].find((el) => el.textContent!.trim() === text)!;

beforeAll(() => {
  (globalThis as any).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  localStorage.clear();
});

test('sorting, filtering and splitting', async () => {
  const { sortMedia, splitForSending } = await import('./media');
  assert.deepEqual(sortMedia(MESSAGES, 'duration', false, 'long').map((m) => m.content.video!.duration >= 180), Array(61).fill(true));
  assert.equal(sortMedia(MESSAGES, 'date', true, 'all')[0].id, 1);
  const spoiler = { video: { isSpoiler: true } };
  const list = [buildMessage(1, 5), buildMessage(2, 5, spoiler), buildMessage(3, 5, { ...spoiler, groupedId: '7' }), buildMessage(4, 5, { ...spoiler, groupedId: '7' }), buildMessage(5, 5)];
  assert.deepEqual(splitForSending(list, true).map((part) => part.map(({ id }) => id)), [[1], [2], [3, 4], [5]]);
  assert.equal(splitForSending(list, false).length, 1);
});

test('sending asks Telegram for the right things', async () => {
  const { sendMedia, deleteMedia } = await import('./media');
  calls.length = 0;
  const from = { id: CHAT_ID, accessHash: '5' } as any;
  const count = await sendMedia({ from, to: { id: '77', accessHash: '6' } as any, messages: [buildMessage(1, 5), buildMessage(2, 5, { video: { isSpoiler: true } })], isClean: true, onProgress: () => {}, getIsStopped: () => false });
  assert.equal(count, 2);
  const [forward, , send] = calls.map(([, args]) => args);
  assert.deepEqual(forward.params.from_peer, { _: 'inputPeerChannel', channel_id: '1234567890', access_hash: '5' });
  assert.equal(forward.params.drop_author, true);
  assert.equal(send.method, 'messages.sendMedia');
  assert.equal(send.params.media.spoiler, undefined);
  calls.length = 0;
  assert.equal(await deleteMedia(from, MESSAGES, () => {}, () => false), 250);
  assert.deepEqual(calls.map(([, args]) => args.params.id.length), [100, 100, 50]);
});

test('media window loads, filters and selects everything', async () => {
  const { default: TeactDOM } = await import('../lib/teact/teact-dom');
  const { getGlobal, setGlobal } = await import('../global');
  const { INITIAL_GLOBAL_STATE, INITIAL_TAB_STATE } = await import('../global/initialState');
  const { getCurrentTabId } = await import('../util/establishMultitabRole');
  const { default: BebraMediaModal } = await import('./BebraMediaModal');
  const tabId = getCurrentTabId();
  setGlobal({
    ...INITIAL_GLOBAL_STATE, ...getGlobal(), currentUserId: '77',
    byTabId: { [tabId]: { ...INITIAL_TAB_STATE, id: tabId } },
    users: { ...INITIAL_GLOBAL_STATE.users, byId: { 77: { id: '77', type: 'userTypeRegular', firstName: 'Я', isSelf: true } } },
    chats: { ...INITIAL_GLOBAL_STATE.chats, byId: { [CHAT_ID]: { id: CHAT_ID, type: 'chatTypeChannel', title: 'Канал', accessHash: '5' } } },
  } as any);
  document.body.innerHTML = '<div id="root"></div><div id="portals"></div>';
  TeactDOM.render(<BebraMediaModal chatId={CHAT_ID} threadId={-1} onClose={() => undefined} />, document.getElementById('root')!);
  await wait(1500);
  expect(document.body.textContent).toContain('Медиа: Канал');
  expect(document.body.textContent).toContain('Всего: 250');
  expect(document.querySelectorAll('.Media').length).toBe(90);
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Длительность"]')!;
  select.value = 'long';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(400);
  expect(document.body.textContent).toContain('Всего: 61');
  button('Выделить всё').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await wait(800);
  expect(document.body.textContent).toContain('Выделено: 61');
  expect(button('Только медиа')).toBeTruthy();
  expect(button('Удалить')).toBeTruthy();
}, 40000);
