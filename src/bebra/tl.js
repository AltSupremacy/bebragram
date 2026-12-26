// Turns {_: 'messages.getHistory', ...} into Telegram's binary format and back,
// using the same schema file the program itself is built from.
export default function makeTl(schemaText) {
	const byName = new Map();      // constructors by name
	const byId = new Map();        // constructors by id
	const methods = new Map();
	const methodsById = new Map();
	let functions = false;
	for (const raw of schemaText.split('\n')) {
		const line = raw.trim();
		if (!line || line.startsWith('//')) continue;
		if (line.startsWith('---')) {
			functions = line.includes('functions');
			continue;
		}
		const match = /^([\w.]+)#([0-9a-f]+) (.*?)= ([^;]+);$/.exec(line);
		if (!match || match[1] === 'vector') continue;
		const args = [];
		for (const part of match[3].trim().split(/\s+/)) {
			if (!part || part.startsWith('{')) continue;
			const colon = part.indexOf(':');
			let type = part.slice(colon + 1), flag = null;
			const optional = /^(\w+)\.(\d+)\?(.+)$/.exec(type);
			if (optional) {
				flag = [optional[1], Number(optional[2])];
				type = optional[3];
			}
			args.push({ name: part.slice(0, colon), type, flag });
		}
		const entry = {
			name: match[1],
			id: parseInt(match[2], 16),
			args,
			type: match[4].trim(),
		};
		if (functions) {
			methods.set(entry.name, entry);
			methodsById.set(entry.id, entry);
		} else {
			byName.set(entry.name, entry);
			byId.set(entry.id, entry);
		}
	}

	const kVector = 0x1cb5c415, kTrue = 0x997275b5, kFalse = 0xbc799737;
	const vectorOf = type => {
		const match = /^[vV]ector<(.+)>$/.exec(type);
		return match ? match[1] : null;
	};

	function utf8Encode(text) {
		const out = [];
		for (const symbol of String(text)) {
			let code = symbol.codePointAt(0);
			if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
			if (code < 0x80) out.push(code);
			else if (code < 0x800) out.push(0xc0 | code >> 6, 0x80 | code & 63);
			else if (code < 0x10000) {
				out.push(0xe0 | code >> 12, 0x80 | code >> 6 & 63, 0x80 | code & 63);
			} else {
				out.push(0xf0 | code >> 18, 0x80 | code >> 12 & 63,
					0x80 | code >> 6 & 63, 0x80 | code & 63);
			}
		}
		return Uint8Array.from(out);
	}
	function utf8Decode(bytes) {
		let out = '';
		for (let i = 0; i < bytes.length;) {
			const first = bytes[i++];
			const more = first < 0x80 ? 0 : first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : 1;
			let code = more === 0 ? first : first & (0x3f >> more);
			for (let k = 0; k < more; ++k) code = code << 6 | (bytes[i++] ?? 0) & 63;
			out += code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
		}
		return out;
	}

	class Writer {
		constructor() {
			this.data = new Uint8Array(1024);
			this.view = new DataView(this.data.buffer);
			this.size = 0;
		}
		need(count) {
			if (this.size + count <= this.data.length) return;
			const data = new Uint8Array(Math.max(this.data.length * 2, this.size + count));
			data.set(this.data);
			this.data = data;
			this.view = new DataView(data.buffer);
		}
		int(value) {
			this.need(4);
			this.view.setInt32(this.size, value | 0, true);
			this.size += 4;
		}
		uint(value) {
			this.need(4);
			this.view.setUint32(this.size, value >>> 0, true);
			this.size += 4;
		}
		long(value) {
			this.need(8);
			this.view.setBigInt64(this.size, BigInt.asIntN(64, BigInt(value)), true);
			this.size += 8;
		}
		double(value) {
			this.need(8);
			this.view.setFloat64(this.size, value, true);
			this.size += 8;
		}
		raw(bytes) {
			this.need(bytes.length);
			this.data.set(bytes, this.size);
			this.size += bytes.length;
		}
		bytes(bytes) {
			const length = bytes.length;
			this.need(length + 8);
			if (length < 254) {
				this.data[this.size++] = length;
			} else {
				this.data[this.size++] = 254;
				this.data[this.size++] = length & 255;
				this.data[this.size++] = length >> 8 & 255;
				this.data[this.size++] = length >> 16 & 255;
			}
			this.raw(bytes);
			while (this.size % 4) {
				this.need(1);
				this.data[this.size++] = 0;
			}
		}
		result() {
			return this.data.slice(0, this.size);
		}
	}

	class Reader {
		constructor(bytes) {
			this.data = bytes;
			this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
			this.at = 0;
		}
		uint() {
			const value = this.view.getUint32(this.at, true);
			this.at += 4;
			return value;
		}
		int() {
			const value = this.view.getInt32(this.at, true);
			this.at += 4;
			return value;
		}
		// Number when it fits exactly, otherwise a string of digits.
		long() {
			const value = this.view.getBigInt64(this.at, true);
			this.at += 8;
			const number = Number(value);
			return Number.isSafeInteger(number) ? number : String(value);
		}
		double() {
			const value = this.view.getFloat64(this.at, true);
			this.at += 8;
			return value;
		}
		raw(count) {
			if (this.at + count > this.data.length) throw new RangeError('TL: data ended too early');
			const value = this.data.slice(this.at, this.at + count);
			this.at += count;
			return value;
		}
		bytes() {
			let length = this.data[this.at++];
			if (length === 254) {
				length = this.data[this.at] | this.data[this.at + 1] << 8 | this.data[this.at + 2] << 16;
				this.at += 3;
			}
			const value = this.raw(length);
			while (this.at % 4) ++this.at;
			return value;
		}
	}

	const asBytes = value => (typeof value === 'string')
		? utf8Encode(value)
		: Uint8Array.from(value);

	// convert(type, value) lets the caller replace 12345 by a real InputPeer.
	function write(out, type, value, path, convert) {
		if (convert) value = convert(type, value);
		const item = vectorOf(type);
		if (item) {
			if (!Array.isArray(value)) throw new TypeError(`${path}: нужен массив (${type})`);
			if (type[0] === 'V') out.uint(kVector);
			out.int(value.length);
			value.forEach((entry, i) => write(out, item, entry, `${path}[${i}]`, convert));
			return;
		}
		switch (type) {
		case 'int':
			if (!Number.isInteger(Number(value))) throw new TypeError(`${path}: нужно целое число`);
			return out.int(Number(value));
		case 'long':
			try { return out.long(value); } catch { throw new TypeError(`${path}: нужно целое число`); }
		case 'double': return out.double(Number(value));
		case 'string': return out.bytes(asBytes(value));
		case 'bytes': return out.bytes(asBytes(value));
		case 'int128': case 'int256': {
			const bytes = asBytes(value), size = type === 'int128' ? 16 : 32;
			if (bytes.length !== size) throw new TypeError(`${path}: нужно ${size} байт`);
			return out.raw(bytes);
		}
		case 'Bool': return out.uint(value ? kTrue : kFalse);
		case 'true': return;
		case '!X': return writeEntry(out, methods, value, path, convert);
		}
		if (value === null || typeof value !== 'object') {
			throw new TypeError(`${path}: нужен объект ${type}, например {_: '...'}`);
		}
		const entry = writeEntry(out, byName, value, path, convert);
		if (entry.type !== type) throw new TypeError(`${path}: ${entry.name} это ${entry.type}, а нужен ${type}`);
	}

	function writeEntry(out, map, value, path, convert) {
		const entry = map.get(value?._);
		if (!entry) throw new TypeError(`${path}: Telegram не знает «${value?._}»`);
		out.uint(entry.id);
		for (const { name, type, flag } of entry.args) {
			if (type === '#') {
				let flags = 0;
				for (const other of entry.args) {
					if (other.flag?.[0] !== name) continue;
					const given = value[other.name];
					const on = other.type === 'true' ? Boolean(given) : given !== undefined && given !== null;
					if (on) flags |= 1 << other.flag[1];
				}
				out.uint(flags);
				continue;
			}
			let given = value[name];
			if (flag) {
				if (given === undefined || given === null) continue;
			} else if (given === undefined) {
				if (type === 'long' && name === 'random_id') given = randomLong();
				else if (type === 'long' && name === 'hash') given = 0;
				else if (type === 'Bool') given = false;
				else throw new TypeError(`${path}: не хватает поля «${name}» (${type})`);
			}
			write(out, type, given, `${path}.${name}`, convert);
		}
		return entry;
	}

	function randomLong() {
		const part = () => BigInt(Math.floor(Math.random() * 0x100000000));
		return part() << 32n | part();
	}

	function read(from, type) {
		const item = vectorOf(type);
		if (item) {
			if (type[0] === 'V' && from.uint() !== kVector) throw new Error('TL: ожидался список');
			const count = from.int();
			const list = [];
			for (let i = 0; i < count; ++i) list.push(read(from, item));
			return list;
		}
		switch (type) {
		case 'int': return from.int();
		case 'long': return from.long();
		case 'double': return from.double();
		case 'string': return utf8Decode(from.bytes());
		case 'bytes': return from.bytes();
		case 'int128': return from.raw(16);
		case 'int256': return from.raw(32);
		case 'true': return true;
		}
		const id = from.uint();
		if (type === '!X') {
			const method = methodsById.get(id);
			if (!method) throw new Error(`TL: неизвестный запрос #${id.toString(16)}`);
			return readFields(from, method);
		}
		if (id === kTrue) return true;
		if (id === kFalse) return false;
		const entry = byId.get(id);
		if (!entry) throw new Error(`TL: неизвестный ответ #${id.toString(16)}`);
		return readFields(from, entry);
	}

	function readFields(from, entry) {
		const result = { _: entry.name };
		const flags = {};
		for (const { name, type, flag } of entry.args) {
			if (type === '#') {
				flags[name] = from.uint();
			} else if (flag && !(flags[flag[0]] >>> flag[1] & 1)) {
				if (type === 'true') result[name] = false;
			} else {
				result[name] = read(from, type);
			}
		}
		return result;
	}

	function resultType(method, params) {
		const entry = methods.get(method);
		if (entry.type !== 'X') return entry.type;
		const query = params[entry.args.find(arg => arg.type === '!X').name];
		return resultType(query._, query);
	}

	return {
		methods, byName,
		methodId(name) {
			const entry = methods.get(name);
			if (!entry) throw new TypeError(`Telegram не знает метод «${name}»`);
			return entry.id;
		},
		decodeMethod(bytes) { return read(new Reader(bytes), '!X'); },
		encodeResult(method, params, value) {
			const out = new Writer();
			write(out, resultType(method, params), value, method);
			return out.result();
		},
		encodeMethod(method, params, convert) {
			const out = new Writer();
			writeEntry(out, methods, { ...params, _: method }, method, convert);
			return out.result();
		},
		decodeResult(method, params, bytes) {
			return read(new Reader(bytes), resultType(method, params));
		},
		encode(type, value) {
			const out = new Writer();
			write(out, type, value, type);
			return out.result();
		},
		decode(type, bytes) {
			return read(new Reader(bytes), type);
		},
		utf8Encode, utf8Decode,
	};
}
