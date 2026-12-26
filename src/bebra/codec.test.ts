import { readFileSync } from 'node:fs';
import assert from 'node:assert';
import { test } from 'vitest';

import { Api as GramJs } from '../lib/gramjs';
import BinaryReader from '../lib/gramjs/extensions/BinaryReader';
import makeTl from './tl';

test('requests of extensions are encoded like requests of the app', () => {
  const codec = makeTl(readFileSync('src/lib/gramjs/tl/static/api.tl', 'utf8'));
  const read = (bytes: Uint8Array) => new BinaryReader(bytes as any).tgReadObject();
  const same = (method: string, params: any, request: any) => {
    assert.deepEqual([...codec.encodeMethod(method, params)], [...request.getBytes()], method);
  };
  const peer = { _: 'inputPeerChannel', channel_id: 123, access_hash: '-9223372036854775801' };
  const gramPeer = new GramJs.InputPeerChannel({ channelId: 123n, accessHash: -9223372036854775801n });
  same('messages.search', { peer, q: '', filter: { _: 'inputMessagesFilterVideo' }, min_date: 0, max_date: 0, offset_id: 5, add_offset: 0, limit: 100, max_id: 0, min_id: 0, hash: 0 },
    new GramJs.messages.Search({ peer: gramPeer, q: '', filter: new GramJs.InputMessagesFilterVideo(), minDate: 0, maxDate: 0, offsetId: 5, addOffset: 0, limit: 100, maxId: 0, minId: 0, hash: 0n }));
  same('messages.forwardMessages', { silent: true, drop_author: true, drop_media_captions: true, from_peer: peer, id: [1, 2], random_id: [7n, -8n], to_peer: { _: 'inputPeerSelf' } },
    new GramJs.messages.ForwardMessages({ silent: true, dropAuthor: true, dropMediaCaptions: true, fromPeer: gramPeer, id: [1, 2], randomId: [7n, -8n], toPeer: new GramJs.InputPeerSelf() }));
  same('channels.deleteMessages', { channel: { _: 'inputChannel', channel_id: '123', access_hash: 5 }, id: [3] },
    new GramJs.channels.DeleteMessages({ channel: new GramJs.InputChannel({ channelId: 123n, accessHash: 5n }), id: [3] }));
  same('messages.deleteHistory', { peer: { _: 'inputPeerUser', user_id: 9, access_hash: 5 }, max_id: 0 },
    new GramJs.messages.DeleteHistory({ peer: new GramJs.InputPeerUser({ userId: 9n, accessHash: 5n }), maxId: 0 }));
  const news = read(codec.encode('Update', { _: 'updateNotifySettings', peer: { _: 'notifyPeer', peer: { _: 'peerChannel', channel_id: 123 } }, notify_settings: { _: 'peerNotifySettings', mute_until: 2147483647 } }));
  assert(news instanceof GramJs.UpdateNotifySettings && news.notifySettings.muteUntil === 2147483647);
  const folder = read(codec.encode('Update', { _: 'updateDialogFilter', id: 4, filter: { _: 'dialogFilter', id: 4, title: { _: 'textWithEntities', text: 'Боты', entities: [] }, pinned_peers: [], include_peers: [peer], exclude_peers: [] } }));
  assert(folder.filter.title.text === 'Боты' && folder.filter.includePeers[0].channelId === 123n);
  const answer = new GramJs.messages.AffectedHistory({ pts: 1, ptsCount: 2, offset: 3 } as any);
  assert.equal(codec.decodeResult('messages.deleteHistory', {}, new Uint8Array(answer.getBytes())).offset, 3);
});
