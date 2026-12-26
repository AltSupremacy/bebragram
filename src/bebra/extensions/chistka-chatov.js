// Same code as in BebraGram for Windows, see dev/syncBebra.py
export default function start(bebra) {
// @name Чистка чатов
// @description Боковое меню → «Чистка чатов»: выбрать сразу все группы, каналы, ботов, контакты, людей или удалённые аккаунты и заглушить их, убрать в архив, добавить в папку или удалить.
// @version 2.0

const FOREVER = 2147483647;
const MUTE_PAUSE = 700;      // паузы, мс: без них Telegram ответит FLOOD_WAIT
const REMOVE_PAUSE = 2500;
const ARCHIVE_PART = 100;    // столько чатов переносим в архив одним запросом
const LONGEST_WAIT = 300;    // если просят ждать дольше, секунд, останавливаемся
const TELEGRAM = 777000;     // сюда приходят коды входа, этот чат не трогаем

let win = null;
let chats = new Map();       // ключ -> чат
let run = 0;                 // меняется, когда надо остановиться
let busy = false;

function post(data) {
	try {
		win?.post(data);
	} catch { win = null; }  // окно уже закрыли
}

async function ask(method, params, stopped) {
	for (;;) {
		try {
			return await bebra.invoke(method, params);
		} catch (error) {
			const wait = Number(/FLOOD(?:_PREMIUM)?_WAIT_(\d+)/.exec(error.message)?.[1] ?? 0);
			if (!wait || wait > LONGEST_WAIT) throw error;
			post({ status: `Telegram просит подождать ${wait} с` });
			for (let left = wait + 1; left > 0; --left) {
				if (stopped()) throw new Error('STOPPED');
				await bebra.sleep(1000);
			}
		}
	}
}

// ----- Список чатов -----

const keyOf = peer => `${peer._}${peer.user_id ?? peer.chat_id ?? peer.channel_id}`;

function describe(dialog, users, groups, archived) {
	const { peer } = dialog;
	const settings = dialog.notify_settings;
	const common = {
		key: keyOf(peer), peer, settings, archived, pinned: Boolean(dialog.pinned),
		muted: (settings.mute_until ?? 0) > Date.now() / 1000, unread: dialog.unread_count,
	};
	if (peer._ === 'peerUser') {
		const user = users.get(String(peer.user_id));
		if (!user || user._ !== 'user' || user.self || user.support || Number(user.id) === TELEGRAM) return null;
		return {
			...common, kind: user.deleted ? 'deleted' : user.bot ? 'bots' : user.contact ? 'contacts' : 'people',
			title: user.deleted ? 'Удалённый аккаунт' : [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Без имени',
			input: { _: 'inputPeerUser', user_id: user.id, access_hash: user.access_hash ?? 0 },
		};
	}
	const chat = groups.get(keyOf(peer));
	if (peer._ === 'peerChat') {
		if (!chat || chat._ === 'chatEmpty') return null;
		return {
			...common, kind: 'groups', title: chat.title, own: Boolean(chat.creator) && !chat.deactivated,
			member: chat._ === 'chat' && !chat.left && !chat.deactivated,
			input: { _: 'inputPeerChat', chat_id: chat.id },
		};
	}
	if (chat?._ !== 'channel' || chat.monoforum || chat.left) return null;
	return {
		...common, kind: chat.megagroup || chat.gigagroup ? 'groups' : 'channels',
		title: chat.title, own: Boolean(chat.creator), admin: Boolean(chat.admin_rights),
		input: { _: 'inputPeerChannel', channel_id: chat.id, access_hash: chat.access_hash ?? 0 },
	};
}

async function loadFolder(folder, found, stopped) {
	const seen = new Set();
	let offset = { offset_date: 0, offset_id: 0, offset_peer: { _: 'inputPeerEmpty' } };
	for (;;) {
		const result = await ask('messages.getDialogs', { folder_id: folder, ...offset, limit: 100, hash: 0 }, stopped);
		if (stopped()) return;
		const users = new Map(result.users.map(user => [String(user.id), user]));
		const groups = new Map(result.chats.map(chat =>
			[`${chat._.startsWith('channel') ? 'peerChannel' : 'peerChat'}${chat.id}`, chat]));
		const messages = new Map(result.messages.filter(message => message.date)
			.map(message => [`${keyOf(message.peer_id)}:${message.id}`, message]));
		let fresh = false, next = null;
		for (const dialog of result.dialogs) {
			if (dialog._ !== 'dialog') continue;
			const key = keyOf(dialog.peer);
			if (!seen.has(key)) { seen.add(key); fresh = true; }
			const chat = describe(dialog, users, groups, folder === 1);
			if (chat) found.set(key, chat);
			const last = messages.get(`${key}:${dialog.top_message}`);
			const input = inputOf(dialog.peer, users, groups);
			if (last && input) next = { offset_date: last.date, offset_id: last.id, offset_peer: input };
		}
		post({ status: `Загружаю чаты: ${found.size}` });
		if (result._ === 'messages.dialogs' || !fresh || !next) return;
		offset = next;
		await bebra.sleep(400);
		if (stopped()) return;
	}
}

function inputOf(peer, users, groups) {
	if (peer._ === 'peerChat') return { _: 'inputPeerChat', chat_id: peer.chat_id };
	const entry = peer._ === 'peerUser' ? users.get(String(peer.user_id)) : groups.get(keyOf(peer));
	if (entry?.access_hash === undefined) return null;
	return peer._ === 'peerUser' ? { _: 'inputPeerUser', user_id: entry.id, access_hash: entry.access_hash }
		: { _: 'inputPeerChannel', channel_id: entry.id, access_hash: entry.access_hash };
}

// ----- Папки -----

let folders = [];             // только обычные: папки по ссылке меняет их владелец
let busyIds = new Set();

async function loadFolders(stopped) {
	const { filters } = await ask('messages.getDialogFilters', {}, stopped);
	busyIds = new Set(filters.map(filter => filter.id));
	folders = filters.filter(filter => filter._ === 'dialogFilter');
}

const inputKey = peer => `${peer._}${peer.user_id ?? peer.chat_id ?? peer.channel_id ?? ''}`;

async function addToFolder({ keys, folder, title }) {
	const list = keys.map(key => chats.get(key)).filter(Boolean);
	if (busy || !list.length) return;
	busy = true;
	const mine = ++run;
	const stopped = () => run !== mine;
	post({ working: true, status: 'Добавляю в папку…' });
	let status;
	try {
		await loadFolders(stopped);  // могли измениться, пока окно было открыто
		let filter = folders.find(entry => entry.id === folder);
		if (!filter) {
			const name = String(title ?? '').trim();
			if (!name) throw new Error('этой папки уже нет');
			let id = 2;
			while (busyIds.has(id)) ++id;
			filter = {
				_: 'dialogFilter', id, title: { _: 'textWithEntities', text: name, entities: [] },
				pinned_peers: [], include_peers: [], exclude_peers: [],
			};
		}
		const wanted = new Set(list.map(chat => inputKey(chat.input)));
		const inside = new Set([...filter.pinned_peers, ...filter.include_peers].map(inputKey));
		const fresh = list.filter(chat => !inside.has(inputKey(chat.input)));
		const changed = {
			...filter,
			include_peers: [...filter.include_peers, ...fresh.map(chat => chat.input)],
			exclude_peers: filter.exclude_peers.filter(peer => !wanted.has(inputKey(peer))),
		};
		if (stopped()) throw new Error('STOPPED');
		if (fresh.length) {
			await ask('messages.updateDialogFilter', { id: changed.id, filter: changed }, stopped);
			tellProgram({ _: 'updateDialogFilter', id: changed.id, filter: changed });
			folders = [...folders.filter(entry => entry.id !== changed.id), changed];
			busyIds.add(changed.id);
		}
		status = `Папка «${filter.title.text}»: добавлено ${fresh.length}`
			+ (fresh.length < list.length ? `, уже были там: ${list.length - fresh.length}` : '');
	} catch (error) {
		if (error.message !== 'STOPPED') bebra.error(error);
		status = error.message === 'STOPPED' ? 'Остановлено, папка не изменилась'
			: /TOO_MUCH|LIMIT/.test(error.message)
			? 'Telegram не разрешил: в папке до 100 чатов и папок до 10, с Premium вдвое больше. Папка не изменилась.'
			: `Не получилось: ${error.message}`;
	}
	busy = false;
	show();
	post({ working: false, status });
}

const show = () => post({
	folders: folders.map(({ id, title, pinned_peers, include_peers }) =>
		({ id, title: title.text, count: pinned_peers.length + include_peers.length })),
	chats: [...chats.values()].map(({ key, kind, title, muted, pinned, own, admin, archived, unread }) =>
		({ key, kind, title, muted, pinned, own, admin, archived, unread })),
});

async function load() {
	if (busy) return;
	busy = true;
	const mine = ++run;
	const stopped = () => run !== mine;
	const found = new Map();
	try {
		await loadFolder(0, found, stopped);
		if (!stopped()) await loadFolder(1, found, stopped);
		if (!stopped()) await loadFolders(stopped);
		if (!stopped()) {
			chats = found;
			show();
			post({ status: '' });
		}
	} catch (error) {
		if (!stopped()) {
			bebra.error(error);
			post({ status: `Не получилось загрузить: ${error.message}` });
		}
	} finally {
		busy = false;
	}
}

// ----- Подсказка программе -----
// О новых настройках уведомлений Telegram сообщает только другим устройствам, а эта программа
// узнала бы после перезапуска. Поэтому добавляем такую же новость к ближайшей настоящей.

let news = [];
let unhook = null;

function tellProgram(update) {
	news.push(update);
	unhook ??= bebra.hook.updates(updates => {
		if (!news.length || updates._ !== 'updateShort' && updates._ !== 'updates') return;
		const list = news;
		news = [];
		setTimeout(() => {
			if (news.length || !unhook) return;
			unhook();
			unhook = null;
		});
		return updates._ === 'updates' ? { ...updates, updates: [...updates.updates, ...list] }
			: { _: 'updates', updates: [updates.update, ...list], users: [], chats: [], date: updates.date, seq: 0 };
	});
}

// ----- Действия -----

async function setMuted(chat, muted, stopped) {
	const { show_previews, silent, stories_muted, stories_hide_sender, other_sound } = chat.settings;
	const until = muted ? FOREVER : 0;
	// Остальные настройки чата передаём как были, иначе Telegram их сбросит.
	await ask('account.updateNotifySettings', {
		peer: { _: 'inputNotifyPeer', peer: chat.input },
		settings: {
			_: 'inputPeerNotifySettings', show_previews, silent, mute_until: until,
			sound: other_sound, stories_muted, stories_hide_sender,
		},
	}, stopped);
	chat.muted = muted;
	chat.settings = { ...chat.settings, mute_until: until };
	tellProgram({
		_: 'updateNotifySettings', peer: { _: 'notifyPeer', peer: chat.peer }, notify_settings: chat.settings,
	});
}

async function removeChat(chat, stopped) {
	if (chat.peer._ === 'peerChannel') {
		await ask('channels.leaveChannel', {
			channel: { _: 'inputChannel', channel_id: chat.input.channel_id, access_hash: chat.input.access_hash },
		}, stopped);
	} else {
		if (chat.member) {
			await ask('messages.deleteChatUser', { chat_id: chat.input.chat_id, user_id: { _: 'inputUserSelf' } }, stopped);
			chat.member = false;
		}
		// Длинную переписку Telegram удаляет за несколько раз. Без revoke: только у себя.
		for (;;) {
			const left = await ask('messages.deleteHistory', { peer: chat.input, max_id: 0 }, stopped);
			if (!left.offset) break;
			if (stopped()) throw new Error('STOPPED');
			await bebra.sleep(500);
		}
	}
	chats.delete(chat.key);
}

async function setArchived(list, archived, stopped) {
	await ask('folders.editPeerFolders', {
		folder_peers: list.map(chat => ({ _: 'inputFolderPeer', peer: chat.input, folder_id: archived ? 1 : 0 })),
	}, stopped);
	for (const chat of list) Object.assign(chat, { archived, pinned: false });
}

const ACTIONS = {
	archive: { name: 'Убираю в архив', pause: REMOVE_PAUSE, part: ARCHIVE_PART, fits: chat => !chat.archived, act: (list, stopped) => setArchived(list, true, stopped) },
	unarchive: { name: 'Достаю из архива', pause: REMOVE_PAUSE, part: ARCHIVE_PART, fits: chat => chat.archived, act: (list, stopped) => setArchived(list, false, stopped) },
	mute: { name: 'Заглушаю', pause: MUTE_PAUSE, fits: chat => !chat.muted, act: (chat, stopped) => setMuted(chat, true, stopped) },
	unmute: { name: 'Включаю звук', pause: MUTE_PAUSE, fits: chat => chat.muted, act: (chat, stopped) => setMuted(chat, false, stopped) },
	// Свои и закреплённые чаты не удаляем никогда.
	remove: { name: 'Удаляю', pause: REMOVE_PAUSE, fits: chat => !chat.own && !chat.pinned, act: removeChat },
};

async function act({ action, keys, count }) {
	const { name, pause, fits, part = 1, act: one } = ACTIONS[action];
	const list = keys.map(key => chats.get(key)).filter(chat => chat && fits(chat));
	if (busy || !list.length) return;
	if (action === 'remove' && Number(count) !== list.length) return post({ status: 'Число не совпало, ничего не удалено' });
	busy = true;
	const mine = ++run;
	const stopped = () => run !== mine;
	let done = 0, failed = 0, reason = '';
	post({ working: true });
	for (let from = 0; from < list.length; from += part) {
		const some = list.slice(from, from + part);
		const title = part === 1 ? some[0].title : 'чаты';
		if (from) await bebra.sleep(pause);
		if (stopped()) break;
		post({ status: part === 1 ? `${name}: ${from + 1} из ${list.length} · ${title}` : `${name}: ${done} из ${list.length}` });
		try {
			await one(part === 1 ? some[0] : some, stopped);
			done += some.length;
		} catch (error) {
			if (error.message === 'STOPPED') break;
			failed += some.length;
			reason = error.message;
			bebra.error(`${title}: ${error.message}`);
			if (/FLOOD/.test(error.message)) break;
		}
	}
	busy = false;
	show();
	const left = list.length - done - failed;
	post({
		working: false,
		status: `Готово: ${done} из ${list.length}.`
			+ (failed ? ` Не вышло: ${failed} (${reason}).` : '') + (left ? ` Осталось: ${left}.` : '')
			+ (action === 'remove' && done ? ' Если чат ещё виден в списке, перезапусти программу.' : ''),
	});
}

bebra.menu.main('Чистка чатов', () => {
	if (win) {
		try { return void win.set({ raise: true }); } catch { win = null; }
	}
	win = bebra.window({
		title: 'Чистка чатов', width: 560, height: 720, file: 'page.html',
		onMessage: data => {
			if (data.reload) return load();
			if (data.stop) { ++run; return; }
			if (data.action === 'folder') return addToFolder(data);
			if (Object.hasOwn(ACTIONS, data.action)) return act(data);
		},
		onClose: () => { ++run; win = null; },
	});
	return load();
});
}
