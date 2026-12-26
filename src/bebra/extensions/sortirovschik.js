// Same code as in BebraGram for Windows, see dev/syncBebra.py
export default function start(bebra) {
// @name Сортировщик видео
// @description Боковое меню → «Сортировщик видео»: берёт видео из выбранных каналов и раскладывает по длительности в твои каналы. Умеет старые и новые.
// @version 1.0

// Границы такие же, как в «Сортировке видео»: секунды, от и до.
const CATEGORIES = { short: [0, 60], medium: [60, 180], long: [180, Infinity] };

const PART = 100;                  // больше за один запрос Telegram не принимает
const SEARCH_PAUSE = 400;          // паузы, мс: без них Telegram ответит FLOOD_WAIT
const SEND_PAUSE = 3000;
const LONGEST_WAIT = 600;          // если просят ждать дольше, секунд, останавливаемся
const NEW_DELAY = 8000;            // ждём, пока придёт весь альбом
const CHECK_EVERY = 15 * 60000;    // на случай, если новость о видео не дошла
const REMEMBER = 50000;            // сколько отправленных видео помнить на каждый канал

const config = { from: [], to: { short: [], medium: [], long: [] }, live: false, ...bebra.storage.get('config', {}) };
const saveConfig = () => bebra.storage.set('config', config);

// cursors: чат -> последнее разобранное сообщение, sent: канал -> номера отправленных файлов.
const state = { cursors: {}, sent: {}, ...JSON.parse(bebra.files.read('state.json') ?? '{}') };
const saveState = () => bebra.files.write('state.json', JSON.stringify(state));
const sentTo = new Map();
const sentSet = key => {
	if (!sentTo.has(key)) sentTo.set(key, new Set(state.sent[key] ?? []));
	return sentTo.get(key);
};
const remember = (key, files) => {
	const set = sentSet(key);
	for (const file of files) set.add(file);
	state.sent[key] = [...set].slice(-REMEMBER);
};

let win = null, run = 0, busy = false, status = '', problems = [];
let chats = new Map(), folders = [];
let cache = new Map();             // что уже загружено для «Отсортировать старые»
let waiting = new Set();           // источники, где появилось новое

class Stopped extends Error {}

function post(data) {
	try { win?.post(data); } catch { win = null; }  // окно уже закрыли
}
const say = text => { status = text; post({ status }); };
const show = () => post({
	config, busy, status, problems,
	chats: [...chats.values()].map(({ key, title, canPost, closed }) => ({ key, title, canPost, closed })),
	folders: folders.map(({ id, title }) => ({ key: `folder${id}`, title })),
});

async function pause(ms, stopped) {
	for (let left = ms; left > 0; left -= 1000) {
		if (stopped()) throw new Stopped();
		await bebra.sleep(Math.min(left, 1000));
	}
	if (stopped()) throw new Stopped();
}

async function ask(method, params, stopped) {
	for (;;) {
		if (stopped()) throw new Stopped();
		try {
			return await bebra.invoke(method, params);
		} catch (error) {
			const wait = Number(/FLOOD(?:_PREMIUM)?_WAIT_(\d+)/.exec(error.message)?.[1] ?? 0);
			if (!wait || wait > LONGEST_WAIT) throw error;
			const before = status;
			say(`Telegram просит подождать ${wait} с`);
			await pause((wait + 1) * 1000, stopped);
			say(before);
		}
	}
}

// ----- Каналы и папки -----

const keyOf = peer => `${peer._}${peer.user_id ?? peer.chat_id ?? peer.channel_id}`;
const inputKey = peer => peer._ === 'inputPeerChannel' ? `peerChannel${peer.channel_id}`
	: peer._ === 'inputPeerChat' ? `peerChat${peer.chat_id}` : '';
const SAVED = { key: 'saved', title: 'Избранное', canPost: true, input: { _: 'inputPeerSelf' } };

function describe(chat) {
	if (chat._ === 'chat' && !chat.left && !chat.deactivated) {
		return {
			key: `peerChat${chat.id}`, title: chat.title, group: true, closed: Boolean(chat.noforwards),
			canPost: true, input: { _: 'inputPeerChat', chat_id: chat.id },
		};
	}
	if (chat._ !== 'channel' || chat.left || chat.monoforum) return null;
	return {
		key: `peerChannel${chat.id}`, title: chat.title, group: Boolean(chat.megagroup || chat.gigagroup),
		closed: Boolean(chat.noforwards),
		canPost: Boolean(chat.creator || chat.admin_rights?.post_messages || chat.megagroup),
		input: { _: 'inputPeerChannel', channel_id: chat.id, access_hash: chat.access_hash ?? 0 },
	};
}

async function loadChats(stopped) {
	const found = new Map();
	for (const folder_id of [0, 1]) {
		const seen = new Set();
		let offset = { offset_date: 0, offset_id: 0, offset_peer: { _: 'inputPeerEmpty' } };
		for (;;) {
			const result = await ask('messages.getDialogs', { folder_id, ...offset, limit: 100, hash: 0 }, stopped);
			const groups = new Map(result.chats.map(chat => [`${chat._.startsWith('channel') ? 'peerChannel' : 'peerChat'}${chat.id}`, chat]));
			const users = new Map(result.users.map(user => [`peerUser${user.id}`, user]));
			const messages = new Map(result.messages.filter(message => message.date)
				.map(message => [`${keyOf(message.peer_id)}:${message.id}`, message]));
			let fresh = false, next = null;
			for (const dialog of result.dialogs) {
				if (dialog._ !== 'dialog') continue;
				const key = keyOf(dialog.peer);
				if (!seen.has(key)) { seen.add(key); fresh = true; }
				const chat = groups.get(key), user = users.get(key);
				const entry = chat && describe(chat);
				if (entry) found.set(key, entry);
				const last = messages.get(`${key}:${dialog.top_message}`);
				const input = user?.access_hash !== undefined
					? { _: 'inputPeerUser', user_id: user.id, access_hash: user.access_hash }
					: chat?._ === 'chat' ? { _: 'inputPeerChat', chat_id: chat.id }
					: chat?.access_hash !== undefined
					? { _: 'inputPeerChannel', channel_id: chat.id, access_hash: chat.access_hash } : null;
				if (last && input) next = { offset_date: last.date, offset_id: last.id, offset_peer: input };
			}
			if (result._ === 'messages.dialogs' || !fresh || !next) break;
			offset = next;
			await pause(SEARCH_PAUSE, stopped);
		}
	}
	const { filters } = await ask('messages.getDialogFilters', {}, stopped);
	found.set(SAVED.key, SAVED);
	chats = found;
	folders = filters.filter(filter => filter.id !== undefined).map(filter => {
		const hidden = new Set((filter.exclude_peers ?? []).map(inputKey));
		const keys = new Set([...filter.pinned_peers, ...filter.include_peers].map(inputKey));
		for (const chat of found.values()) {
			if (chat !== SAVED && !hidden.has(chat.key) && (chat.group ? filter.groups : filter.broadcasts)) keys.add(chat.key);
		}
		return { id: filter.id, title: filter.title.text, keys };
	});
	// Канал могли переименовать.
	for (const list of [config.from, ...Object.values(config.to)]) {
		for (const entry of list) {
			entry.title = chats.get(entry.key)?.title ?? folders.find(({ id }) => `folder${id}` === entry.key)?.title ?? entry.title;
		}
	}
}

// Папки разворачиваем каждый раз: добавил канал в папку, и он сразу стал источником.
// Из конечных каналов не берём никогда, иначе видео пойдут по кругу.
function sources() {
	const targets = new Set(Object.values(config.to).flat().map(({ key }) => key));
	const keys = new Set(config.from.flatMap(({ key }) => key.startsWith('folder')
		? [...folders.find(({ id }) => `folder${id}` === key)?.keys ?? []] : [key]));
	return [...keys].filter(key => !targets.has(key)).map(key => chats.get(key)).filter(chat => chat && chat !== SAVED);
}

const ready = () => config.from.length > 0 && Object.values(config.to).some(list => list.length > 0);

// ----- Видео -----

async function newestId(chat, stopped) {
	const { messages } = await ask('messages.getHistory', {
		peer: chat.input, offset_id: 0, offset_date: 0, add_offset: 0, limit: 1, max_id: 0, min_id: 0, hash: 0,
	}, stopped);
	return messages?.[0]?.id ?? 0;
}

// Все видео новее указанного сообщения, от старых к новым. Сами видео не скачиваются.
async function loadVideos(chat, after, stopped, progress = () => {}) {
	const items = [];
	for (let offset = 0;;) {
		const result = await ask('messages.search', {
			peer: chat.input, q: '', filter: { _: 'inputMessagesFilterVideo' }, min_date: 0, max_date: 0,
			offset_id: offset, add_offset: 0, limit: PART, max_id: 0, min_id: after, hash: 0,
		}, stopped);
		const messages = (result.messages ?? []).filter(message => message.id > after);
		for (const message of messages) {
			const file = message.media?.document;
			if (message._ !== 'message' || !file || message.noforwards || message.media.ttl_seconds) continue;
			const video = file.attributes?.find(entry => entry._ === 'documentAttributeVideo');
			items.push({
				id: message.id, file: String(file.id), duration: video?.duration ?? 0,
				spoiler: Boolean(message.media.spoiler), album: String(message.grouped_id ?? ''),
			});
		}
		const next = messages.length ? Math.min(...messages.map(message => message.id)) : 0;
		if (!next || next === offset || result._ === 'messages.messages') break;
		offset = next;
		progress(items.length);
		await pause(SEARCH_PAUSE, stopped);
	}
	return items.sort((a, b) => a.id - b.id);
}

const fits = (item, [from, to]) => item.duration > 0 && item.duration >= from && item.duration < to;

function unsent(items, category, key) {
	const known = new Set();
	return items.filter(item => {
		if (!fits(item, CATEGORIES[category]) || sentSet(key).has(item.file) || known.has(item.file)) return false;
		known.add(item.file);
		return true;
	});
}

// Спойлеры отдельно: по одному, а соседи из одного альбома вместе (до 10).
function split(items) {
	const parts = [];
	for (const item of items) {
		const part = parts.at(-1), last = part?.at(-1);
		const together = last && last.spoiler === item.spoiler && (!item.spoiler
			|| item.album && item.album === last.album && part.length < 10);
		if (together) part.push(item); else parts.push([item]);
	}
	return parts;
}

// Порции по 100, но альбом между порциями не режем.
function portions(items) {
	const result = [];
	for (let from = 0; from < items.length;) {
		let till = Math.min(from + PART, items.length);
		if (till < items.length && items[till].album) {
			let start = till;
			while (start > from && items[start - 1].album === items[till].album) --start;
			if (start > from) till = start;
		}
		result.push(items.slice(from, till));
		from = till;
	}
	return result;
}

const randomId = () => BigInt(Math.floor(Math.random() * 2 ** 31)) << 32n | BigInt(Math.floor(Math.random() * 2 ** 32));

// Пересылка сохраняет спойлер, поэтому тот же файл отправляем как новый.
// Сообщения спрашиваем заново: ссылки на файлы у Telegram быстро устаревают.
async function sendOpen(chat, part, peer, stopped) {
	const id = part.map(item => ({ _: 'inputMessageID', id: item.id }));
	const { channel_id, access_hash } = chat.input;
	const { messages } = await ask(...(channel_id
		? ['channels.getMessages', { channel: { _: 'inputChannel', channel_id, access_hash }, id }]
		: ['messages.getMessages', { id }]), stopped);
	const file = (name, source) => ({ _: name, id: source.id, access_hash: source.access_hash, file_reference: source.file_reference });
	const list = part.map(item => messages.find(message => message.id === item.id))
		.filter(message => message?.media?.document && !message.noforwards && !message.media.ttl_seconds)
		.map(({ media }) => ({
			_: 'inputMediaDocument', id: file('inputDocument', media.document),
			...(media.video_cover?._ === 'photo' ? { video_cover: file('inputPhoto', media.video_cover) } : {}),
		}));
	if (list.length === 1) {
		await ask('messages.sendMedia', { silent: true, peer, media: list[0], message: '', random_id: randomId() }, stopped);
	} else if (list.length) {
		await ask('messages.sendMultiMedia', {
			silent: true, peer,
			multi_media: list.map(media => ({ _: 'inputSingleMedia', media, random_id: randomId(), message: '' })),
		}, stopped);
	}
	return list.length;
}

async function sendPart(chat, part, target, stopped) {
	if (part[0].spoiler) return sendOpen(chat, part, target.input, stopped);
	await ask('messages.forwardMessages', {
		silent: true, drop_author: true, drop_media_captions: true, from_peer: chat.input,
		id: part.map(item => item.id), random_id: part.map(randomId), to_peer: target.input,
	}, stopped);
	return part.length;
}

const routes = () => Object.entries(config.to).flatMap(([category, list]) =>
	list.map(({ key, title }) => ({ category, key, title, target: chats.get(key) })));

// Разбирает один источник и запоминает место после каждой порции: прервёшь, и продолжит отсюда.
async function sortSource(chat, where, stopped) {
	if (chat.closed) return 0;
	if (state.cursors[chat.key] === undefined) {
		// Источник добавлен только что: старое берём отдельной кнопкой.
		state.cursors[chat.key] = await newestId(chat, stopped);
		saveState();
		return 0;
	}
	const after = state.cursors[chat.key];
	const items = (cache.get(chat.key) ?? await loadVideos(chat, after, stopped)).filter(item => item.id > after);
	let sent = 0;
	for (const portion of portions(items)) {
		for (const { category, key, title, target } of routes()) {
			if (!target) throw new Error(`канал «${title}» не найден`);
			for (const part of split(unsent(portion, category, key))) {
				say(`${where}${chat.title} → ${title}. Отправлено: ${total + sent}`);
				sent += await sendPart(chat, part, target, stopped);
				remember(key, part.map(item => item.file));
				saveState();
				await pause(SEND_PAUSE, stopped);
			}
		}
		state.cursors[chat.key] = portion.at(-1).id;
		saveState();
	}
	return sent;
}

// Что уже лежит в конечных каналах, второй раз не отправляем, даже если положили туда не мы.
async function learnTargets(again, stopped) {
	for (const { key, title, target } of routes()) {
		if (!target || !again && state.sent[key]) continue;
		const name = `Смотрю, что уже есть в «${title}»`;
		say(name);
		const items = await loadVideos(target, 0, stopped, count => say(`${name}: ${count}`));
		remember(key, items.map(item => item.file));
	}
	saveState();
}

let total = 0;
const ERRORS = {
	CHAT_FORWARDS_RESTRICTED: 'пересылка запрещена',
	CHAT_WRITE_FORBIDDEN: 'в конечный канал нельзя писать',
	CHAT_ADMIN_REQUIRED: 'в конечном канале нужны права администратора',
	CHANNEL_PRIVATE: 'канал недоступен',
};

// Одновременно идёт только одна работа. finish решает, что написать в конце.
async function work(action) {
	if (busy) return false;
	busy = true;
	const mine = ++run;
	const stopped = () => run !== mine;
	show();
	try {
		await action(stopped);
	} catch (error) {
		if (error instanceof Stopped) say(`Остановлено. Отправлено: ${total}`);
		else {
			bebra.error(error);
			say(`Не получилось: ${ERRORS[error.message] ?? error.message}`);
		}
	}
	busy = false;
	show();
	if (config.live && waiting.size) setTimeout(checkNew, 1000);
	return true;
}

async function sortAll(list, stopped) {
	total = 0;
	problems = list.filter(chat => chat.closed).map(chat => `${chat.title}: пересылка запрещена`);
	const open = list.filter(chat => !chat.closed);
	await learnTargets(false, stopped);
	for (const [index, chat] of open.entries()) {
		const where = open.length > 1 ? `${index + 1} из ${open.length}: ` : '';
		say(`${where}${chat.title}. Отправлено: ${total}`);
		try {
			total += await sortSource(chat, where, stopped);
		} catch (error) {
			if (error instanceof Stopped || /FLOOD/.test(error.message)) throw error;
			bebra.error(`${chat.title}: ${error.message}`);
			problems.push(`${chat.title}: ${ERRORS[error.message] ?? error.message}`);
		}
		cache.delete(chat.key);
	}
}

// ----- Старые видео: сначала считаем, потом спрашиваем -----

const countOld = () => work(async stopped => {
	cache = new Map();
	total = 0;
	say('Загружаю список каналов…');
	await loadChats(stopped);
	await learnTargets(true, stopped);
	const list = sources(), open = list.filter(chat => !chat.closed);
	const counts = { short: 0, medium: 0, long: 0 };
	const planned = new Map();
	let parts = 0;
	for (const [index, chat] of open.entries()) {
		const name = `Считаю видео, ${index + 1} из ${open.length}: ${chat.title}`;
		say(name);
		let items;
		try {
			items = await loadVideos(chat, 0, stopped, count => say(`${name}, ${count}`));
		} catch (error) {
			if (error instanceof Stopped || /FLOOD/.test(error.message)) throw error;
			bebra.error(`${chat.title}: ${error.message}`);
			continue;
		}
		cache.set(chat.key, items);
		for (const { category, key } of routes()) {
			if (!planned.has(key)) planned.set(key, new Set());
			const fresh = unsent(items, category, key).filter(item => !planned.get(key).has(item.file));
			for (const item of fresh) planned.get(key).add(item.file);
			counts[category] += fresh.length;
			for (const portion of portions(items)) {
				const chosen = new Set(portion);
				parts += split(fresh.filter(item => chosen.has(item))).length;
			}
		}
	}
	say('');
	post({ question: { counts, sources: open.length, closed: list.length - open.length, minutes: Math.ceil(parts * (SEND_PAUSE + 1000) / 60000) } });
});

const sortOld = () => work(async stopped => {
	const list = sources().filter(chat => cache.has(chat.key));
	for (const chat of list) state.cursors[chat.key] = 0;
	saveState();
	await sortAll(list, stopped);
	say(`Старые разобраны. Отправлено: ${total}`);
}).then(() => { cache = new Map(); });

// ----- Новые видео -----

const chatIdOf = key => key.startsWith('peerChannel') ? -(1e12 + Number(key.slice(11))) : -Number(key.slice(8));
let timer = 0;

function checkNew() {
	if (!config.live || !ready() || busy) return;
	const ids = waiting;
	waiting = new Set();
	return work(async stopped => {
		if (!chats.size || ids.has('all')) await loadChats(stopped);
		await sortAll(sources().filter(chat => ids.has('all') || ids.has(chatIdOf(chat.key))), stopped);
		say(total ? `Новые отправлены: ${total}. Жду следующие` : 'Жду новые видео');
	});
}

function checkSoon(id) {
	waiting.add(id);
	clearTimeout(timer);
	timer = setTimeout(checkNew, id === 'all' ? 0 : NEW_DELAY);
}

bebra.on('message', message => {
	if (config.live && message.media?.type === 'video'
		&& (!chats.size || sources().some(chat => chatIdOf(chat.key) === message.chatId))) checkSoon(message.chatId);
});
setInterval(() => { if (config.live) checkSoon('all'); }, CHECK_EVERY);
if (config.live) setTimeout(() => checkSoon('all'), 10000);

// ----- Окно -----

function change({ from, to }) {
	if (busy) return;
	const clean = list => (Array.isArray(list) ? list : []).map(({ key, title }) => ({ key: String(key), title: String(title) }));
	config.from = clean(from);
	for (const category of Object.keys(CATEGORIES)) config.to[category] = clean(to?.[category]);
	if (!ready()) config.live = false;
	saveConfig();
	show();
	if (config.live) checkSoon('all');
}

function setLive(on) {
	config.live = Boolean(on) && ready();
	saveConfig();
	show();
	if (config.live) checkSoon('all');
	else if (!busy) say('');
}

bebra.menu.main('Сортировщик видео', () => {
	if (win) {
		try { return void win.set({ raise: true }); } catch { win = null; }
	}
	win = bebra.window({
		title: 'Сортировщик видео', width: 580, height: 720, file: 'page.html',
		onMessage: data => {
			if (data.change) return change(data.change);
			if (data.live !== undefined) return setLive(data.live);
			if (data.stop) { ++run; waiting = new Set(); return setLive(false); }
			if (data.old && ready()) return countOld();
			if (data.yes && cache.size) return sortOld();
			if (data.no) cache = new Map();
		},
		onClose: () => { win = null; },  // работа продолжается и без окна
	});
	show();
	if (!busy) {
		return work(async stopped => {
			say('Загружаю список каналов…');
			await loadChats(stopped);
			say(config.live ? 'Жду новые видео' : '');
		});
	}
});
}
