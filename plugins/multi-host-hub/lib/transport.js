var multiHostHubTransport = (function(exports) {

Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
// src/virtual-session.ts
/** Virtual Session identities that route a remote Session through the local client transport. */
	const VIRTUAL_SESSION_PREFIX = "mhh:";
	const INVALID_PART = /[\s\u0000-\u001f\u007f:]/;
	function validPart(value, maxLength) {
		return typeof value === "string" && value !== "" && value.length <= maxLength && !INVALID_PART.test(value);
	}
	function validHostPart(value) {
		return validPart(value, 200);
	}
	function validSessionPart(value) {
		return validPart(value, 256);
	}
	/** Build the virtual Session id for a remote host and Session, or `''` for unusable parts. */
	function virtualSessionId(hostId, sessionId) {
		if (!validHostPart(hostId) || !validSessionPart(sessionId)) return "";
		return `${VIRTUAL_SESSION_PREFIX}${hostId}:${sessionId}`;
	}
	/** Parse a virtual Session id; `null` for local or malformed ids. */
	function parseVirtualSessionId(id) {
		if (typeof id !== "string" || !id.startsWith("mhh:")) return null;
		const rest = id.slice(4);
		const separator = rest.indexOf(":");
		if (separator <= 0) return null;
		const hostId = rest.slice(0, separator);
		const sessionId = rest.slice(separator + 1);
		if (!validHostPart(hostId) || !validSessionPart(sessionId)) return null;
		return {
			hostId,
			sessionId
		};
	}

// ../../node_modules/.bun/@deepseek-ai+dsh-util-values@0.4.0-rc.1+b838f3cff2ca679c/node_modules/@deepseek-ai/dsh-util-values/lib/index.js
/**
	* Lazily scanned view of one JSON object's top-level fields, built from text
	* that may still be streaming or from an already parsed object. Nothing is
	* scanned until a reader asks; the view remembers every question it answered
	* and reports changed answers when the owner refreshes for publication.
	* Used for model tool-call arguments: a row reads the fields it
	* cares about at whatever granularity it displays, at every stage of the call.
	* @module @deepseek-ai/dsh-util-values/src/partial-json
	*/
	const SIMPLE_ESCAPES = {
		"\"": "\"",
		"\\": "\\",
		"/": "/",
		b: "\b",
		f: "\f",
		n: "\n",
		r: "\r",
		t: "	"
	};
	const CONTENT_ESCAPE = /[\\\u0000-\u001f]/u;
	function isWhitespace(c) {
		return c === " " || c === "\n" || c === "\r" || c === "	";
	}
	function isHex(c) {
		return c >= "0" && c <= "9" || c >= "a" && c <= "f" || c >= "A" && c <= "F";
	}
	/**
	* The view. A streaming instance grows through {@link PartialArguments.append};
	* {@link PartialArguments.fromText} and {@link PartialArguments.fromObject} build
	* sealed instances over a finished call. Every reader is total: an absent or
	* differently typed field answers `undefined` (or `false`), never throws.
	*/
	var PartialArguments = class PartialArguments {
		/** The view of a call with no arguments available. */
		static EMPTY = PartialArguments.fromObject({});
		/**
		* View finished argument text without scanning it until a reader asks.
		* @param text - the complete argument JSON text.
		* @returns a sealed view.
		*/
		static fromText(text) {
			const view = new PartialArguments();
			view.append(text);
			view.sealed = true;
			return view;
		}
		/**
		* View an already parsed argument payload, such as a PTC dispatch object.
		* @param value - the parsed argument value.
		* @returns a sealed view; a non-object payload has no fields.
		*/
		static fromObject(value) {
			const view = new PartialArguments();
			view.object = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
			view.sealed = true;
			return view;
		}
		/**
		* The source: text so far or a parsed object, plus whether it can still grow.
		* These are the only enumerable fields, so two views over the same source
		* compare equal structurally however far each has been read.
		*/
		chunks = [];
		object;
		sealed = false;
		#ends = [];
		#size = 0;
		#consumed = 0;
		#mode = "root";
		#escape = false;
		#keyStart = 0;
		#keyEscaped = false;
		#key = "";
		#current = null;
		#nestedEnds = [];
		#nestedInString = false;
		#invalidAt;
		#invalidValue = false;
		#entries = /* @__PURE__ */ new Map();
		#order = [];
		#reads = /* @__PURE__ */ new Map();
		/** Whether this view rejects further appends; does not scan text or register reads. */
		get isSealed() {
			return this.sealed;
		}
		/** Whether indexing or a content read found invalid JSON; unread value contents are not validated. */
		get invalid() {
			this.scan();
			return this.#mode === "invalid" || this.#invalidValue;
		}
		/**
		* Retain streamed argument text without scanning or comparing observed answers.
		* @param fragment - the text following every fragment appended before.
		*/
		append(fragment) {
			if (this.sealed) throw new Error("PartialArguments: cannot append to a sealed view");
			if (fragment.length === 0) return;
			this.chunks.push(fragment);
			this.#size += fragment.length;
			this.#ends.push(this.#size);
		}
		/**
		* Reconcile a streamed prefix with authoritative complete text without joining the fragments.
		* @param text - the final argument text, which replaces missing or conflicting deltas.
		* @returns this view sealed with its caches retained when every character matches; otherwise a new sealed view.
		*/
		settle(text) {
			if (this.object !== void 0 || text.length !== this.#size) return PartialArguments.fromText(text);
			let offset = 0;
			for (const chunk of this.chunks) {
				if (!text.startsWith(chunk, offset)) return PartialArguments.fromText(text);
				offset += chunk.length;
			}
			this.chunks = text.length === 0 ? [] : [text];
			this.#ends = text.length === 0 ? [] : [text.length];
			this.sealed = true;
			return this;
		}
		/**
		* Compare observed answers and advance their publication baseline. Unread views remain unscanned.
		* @returns whether any observed answer changed since its first read or the preceding refresh.
		*/
		refresh() {
			if (this.#reads.size === 0) return false;
			this.scan();
			let changed = false;
			let completions = false;
			for (const read of this.#reads.values()) {
				if (read.completion) {
					completions = true;
					continue;
				}
				changed = this.refreshRead(read) || changed;
			}
			if (completions) {
				for (const read of this.#reads.values()) if (read.completion) changed = this.refreshRead(read) || changed;
			}
			if (this.sealed) this.#reads.clear();
			return changed;
		}
		refreshRead(read) {
			const now = read.answer();
			if (Object.is(now, read.last)) return false;
			read.last = now;
			return true;
		}
		/**
		* Check whether no further fields can arrive.
		* @returns whether the outer object closed, indexing failed, or the view is sealed; unread values are not validated.
		*/
		closed() {
			return this.remember("closed", "", () => this.closedNow());
		}
		/**
		* List discovered fields in first-appearance order.
		* @returns top-level keys seen so far, in first-appearance order.
		*/
		keys() {
			return this.remember("keys", "", () => this.keysNow(), (keys) => keys.length);
		}
		/**
		* Check whether a top-level field has appeared.
		* @param key - argument name.
		* @returns whether the field has appeared (a string opened or another value began).
		*/
		has(key) {
			return this.remember("has", key, () => this.hasNow(key));
		}
		/**
		* Check whether a field's closing delimiter has arrived, without validating its contents.
		* @param key - argument name.
		* @returns whether its delimiter arrived and no content reader has reported an error for this value.
		*/
		complete(key) {
			return this.remember("complete", key, () => this.completeNow(key));
		}
		/**
		* Read string length without materializing its text.
		* @param key - argument name.
		* @param options - change granularity for a streaming string.
		* @returns decoded UTF-16 length of the string field so far; undefined when absent or not a string.
		*/
		stringLength(key, options) {
			const step = Math.max(1, Math.floor(options?.step ?? 1));
			const offset = options?.offset ?? 0;
			return this.remember(`length:${step}:${offset}`, key, () => this.lengthNow(key), (length) => length === void 0 ? void 0 : Math.ceil((length + offset) / step));
		}
		/**
		* Check a string against a decoded UTF-16 length limit without materializing it.
		* @param key - argument name.
		* @param maxLength - decoded UTF-16 limit, floored to at least zero.
		* @returns whether the string is longer than the limit; false when absent or not a string.
		*/
		stringExceeds(key, maxLength) {
			const limit = Math.max(0, Math.floor(maxLength));
			return this.remember(`exceeds:${limit}`, key, () => (this.lengthNow(key, limit + 1) ?? 0) > limit);
		}
		/**
		* Read a decoded string, including a streaming prefix.
		* @param key - argument name.
		* @returns the string field's decoded text so far; undefined when absent or not a string.
		*/
		text(key) {
			return this.remember("text", key, () => this.textNow(key));
		}
		/**
		* Read at most the first decoded UTF-16 units of a string.
		* @param key - argument name.
		* @param maxLength - maximum decoded UTF-16 length, floored to at least one.
		* @returns the bounded string prefix; undefined when absent or not a string.
		*/
		textPrefix(key, maxLength) {
			const limit = Math.max(1, Math.floor(maxLength));
			return this.remember(`prefix:${limit}`, key, () => this.textPrefixNow(key, limit));
		}
		/**
		* Read a completed non-string argument.
		* @param key - argument name.
		* @returns the parsed non-string value once it closed; undefined while open, absent, or a string.
		*/
		value(key) {
			return this.remember("value", key, () => this.valueNow(key));
		}
		/** Answer a question and, on a streaming view, remember it for change detection. */
		remember(kind, key, read, comparison) {
			this.scan();
			const result = read();
			if (!this.sealed) {
				const id = `${kind}/${key}`;
				if (!this.#reads.has(id)) this.#reads.set(id, {
					completion: kind === "complete",
					answer: comparison === void 0 ? read : () => comparison(read()),
					last: comparison === void 0 ? result : comparison(result)
				});
			}
			return result;
		}
		closedNow() {
			return this.sealed || this.#mode === "closed" || this.#mode === "invalid";
		}
		keysNow() {
			return this.object === void 0 ? this.#order : Object.keys(this.object);
		}
		hasNow(key) {
			return this.object === void 0 ? this.#entries.has(key) : Object.hasOwn(this.object, key);
		}
		completeNow(key) {
			if (this.object !== void 0) return Object.hasOwn(this.object, key);
			const entry = this.#entries.get(key);
			return entry !== void 0 && entry.end >= 0 && (entry.kind === "string" ? entry.invalidAt === void 0 : !entry.invalid);
		}
		lengthNow(key, limit = Number.POSITIVE_INFINITY) {
			if (this.object !== void 0) {
				const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
				return typeof field === "string" ? field.length : void 0;
			}
			const entry = this.#entries.get(key);
			if (entry?.kind !== "string") return void 0;
			if (entry.text !== void 0 && entry.text.at === entry.end) return entry.text.length;
			const read = entry.length ??= {
				at: entry.start,
				length: 0,
				text: ""
			};
			this.readString(entry, read, limit, false);
			return read.length;
		}
		textNow(key) {
			if (this.object !== void 0) {
				const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
				return typeof field === "string" ? field : void 0;
			}
			const entry = this.#entries.get(key);
			if (entry?.kind !== "string") return void 0;
			if (entry.text === void 0 && entry.end >= 0 && entry.needsDecoding && entry.invalidAt === void 0) {
				let text;
				try {
					text = JSON.parse(`"${this.slice(entry.start, entry.end)}"`);
				} catch (_error) {}
				if (text !== void 0) entry.text = {
					at: entry.end,
					length: text.length,
					text
				};
			}
			const read = entry.text ??= {
				at: entry.start,
				length: 0,
				text: ""
			};
			this.readString(entry, read, Number.POSITIVE_INFINITY, true);
			return read.text;
		}
		textPrefixNow(key, maxLength) {
			if (this.object !== void 0) {
				const field = Object.hasOwn(this.object, key) ? this.object[key] : void 0;
				return typeof field === "string" ? field.slice(0, maxLength) : void 0;
			}
			const entry = this.#entries.get(key);
			if (entry?.kind !== "string") return void 0;
			const prefixes = entry.prefixes ??= /* @__PURE__ */ new Map();
			let read = prefixes.get(maxLength);
			if (read === void 0) {
				read = {
					at: entry.start,
					length: 0,
					text: ""
				};
				prefixes.set(maxLength, read);
			}
			this.readString(entry, read, maxLength, true);
			return read.text;
		}
		valueNow(key) {
			if (this.object !== void 0) {
				if (!Object.hasOwn(this.object, key)) return void 0;
				const field = this.object[key];
				return typeof field === "string" ? void 0 : field;
			}
			const entry = this.#entries.get(key);
			if (entry?.kind !== "value" || entry.end < 0 || entry.invalid) return void 0;
			if (entry.parsed === void 0) try {
				entry.parsed = JSON.parse(this.slice(entry.start, entry.end));
			} catch (_error) {
				entry.invalid = true;
				this.#invalidValue = true;
			}
			return entry.parsed;
		}
		chunkAt(at) {
			let low = 0;
			let high = this.#ends.length;
			while (low < high) {
				const mid = low + high >>> 1;
				if (this.#ends[mid] <= at) low = mid + 1;
				else high = mid;
			}
			return low;
		}
		/** Materialize only a requested range, never the cumulative source. */
		slice(start, end) {
			if (start >= end) return "";
			const first = this.chunkAt(start);
			const last = this.chunkAt(end - 1);
			const base = first === 0 ? 0 : this.#ends[first - 1];
			if (first === last) return this.chunks[first].slice(start - base, end - base);
			const parts = [this.chunks[first].slice(start - base)];
			for (let i = first + 1; i < last; i++) parts.push(this.chunks[i]);
			parts.push(this.chunks[last].slice(0, end - this.#ends[last - 1]));
			return parts.join("");
		}
		readString(entry, read, limit, materialize) {
			const end = Math.min(entry.end < 0 ? this.#consumed : entry.end, entry.invalidAt ?? Number.POSITIVE_INFINITY, this.#invalidAt ?? Number.POSITIVE_INFINITY);
			if (!entry.needsDecoding) {
				const length = Math.min(end - read.at, limit - read.length);
				if (length <= 0) return;
				if (materialize) read.text += this.slice(read.at, read.at + length);
				read.at += length;
				read.length += length;
				return;
			}
			let chunkIndex = this.chunkAt(read.at);
			while (read.at < end && read.length < limit) {
				const base = chunkIndex === 0 ? 0 : this.#ends[chunkIndex - 1];
				const chunk = this.chunks[chunkIndex];
				const remaining = chunk.slice(read.at - base, Math.min(chunk.length, end - base));
				const boundary = remaining.search(CONTENT_ESCAPE);
				const length = Math.min(boundary < 0 ? remaining.length : boundary, limit - read.length);
				if (length > 0) {
					if (materialize) read.text += remaining.slice(0, length);
					read.at += length;
					read.length += length;
					if (read.at === base + chunk.length) chunkIndex++;
					continue;
				}
				const type = remaining.length > 1 ? remaining[1] : read.at + 1 < end ? this.chunks[chunkIndex + 1][0] : void 0;
				let decoded;
				let width = 2;
				if (remaining[0] === "\\" && type === void 0 && entry.end < 0) return;
				if (remaining[0] === "\\" && type === "u") {
					const hex = this.slice(read.at + 2, Math.min(end, read.at + 6));
					let valid = true;
					for (let i = 0; i < hex.length; i++) if (!isHex(hex[i])) valid = false;
					if (valid) {
						if (hex.length < 4 && entry.end < 0) return;
						if (hex.length === 4) decoded = String.fromCharCode(Number.parseInt(hex, 16));
					}
					width = 6;
				} else if (remaining[0] === "\\" && type !== void 0) decoded = SIMPLE_ESCAPES[type];
				if (decoded === void 0) {
					entry.invalidAt = read.at;
					this.#invalidValue = true;
					return;
				}
				if (materialize) read.text += decoded;
				read.length++;
				read.at += width;
				while (chunkIndex < this.chunks.length && read.at >= this.#ends[chunkIndex]) chunkIndex++;
			}
		}
		/** Locate new field ranges without decoding or parsing their contents. */
		scan() {
			if (this.object !== void 0 || this.#consumed === this.#size) return;
			for (let i = this.chunkAt(this.#consumed); i < this.chunks.length && this.#invalidAt === void 0; i++) {
				const pending = this.chunks[i];
				const base = i === 0 ? 0 : this.#ends[i - 1];
				for (let index = this.#consumed - base; index < pending.length && this.#mode !== "invalid"; index++) {
					if (this.#mode === "string" || this.#mode === "nested" && this.#nestedInString) {
						const end = this.stringBoundary(pending, index);
						this.#consumed += end - index;
						index = end;
						if (index === pending.length) break;
					}
					this.step(pending[index], this.#consumed);
					this.#consumed++;
				}
			}
		}
		/** Only raw quotes and their preceding backslash runs can terminate a string. */
		stringBoundary(fragment, start) {
			let at = start;
			while (true) {
				const quote = fragment.indexOf("\"", at);
				const end = quote < 0 ? fragment.length : quote;
				if (this.#mode === "string") {
					const entry = this.#current;
					if (!entry.needsDecoding && CONTENT_ESCAPE.test(fragment.slice(at, end))) entry.needsDecoding = true;
				}
				let slashStart = end;
				while (slashStart > at && fragment[slashStart - 1] === "\\") slashStart--;
				const escaped = (end - slashStart) % 2 === 1 !== (slashStart === at && this.#escape);
				this.#escape = quote < 0 && escaped;
				if (quote < 0 || !escaped) return end;
				at = quote + 1;
			}
		}
		step(c, at) {
			switch (this.#mode) {
				case "root":
					if (isWhitespace(c)) return;
					if (c === "{") {
						this.#mode = "key-or-end";
						return;
					}
					this.fail();
					return;
				case "key-or-end":
					if (isWhitespace(c)) return;
					if (c === "}") {
						this.#mode = "closed";
						return;
					}
					if (c === "\"") {
						this.beginKey(at);
						return;
					}
					this.fail();
					return;
				case "key-only":
					if (isWhitespace(c)) return;
					if (c === "\"") {
						this.beginKey(at);
						return;
					}
					this.fail();
					return;
				case "key":
					this.stepKey(c, at);
					return;
				case "colon":
					if (isWhitespace(c)) return;
					if (c === ":") {
						this.#mode = "value";
						return;
					}
					this.fail();
					return;
				case "value":
					this.beginValue(c, at);
					return;
				case "string": {
					const entry = this.#current;
					entry.end = at;
					this.#current = null;
					this.#mode = "comma-or-end";
					return;
				}
				case "scalar":
					this.stepScalar(c, at);
					return;
				case "nested":
					this.stepNested(c, at);
					return;
				case "comma-or-end":
					if (isWhitespace(c)) return;
					if (c === ",") {
						this.#mode = "key-only";
						return;
					}
					if (c === "}") {
						this.#mode = "closed";
						return;
					}
					this.fail();
					return;
				case "closed":
					if (isWhitespace(c)) return;
					this.fail();
					return;
				/* v8 ignore next 2 -- scan() stops stepping once the view is invalid. */
				case "invalid": return;
				/* v8 ignore next 2 -- Every scanner mode has a handler above. */
				default: assertNever(this.#mode);
			}
		}
		fail() {
			this.#invalidAt = this.#consumed;
			this.#mode = "invalid";
			this.#current = null;
		}
		beginKey(at) {
			this.#mode = "key";
			this.#keyStart = at + 1;
			this.#keyEscaped = false;
			this.#escape = false;
		}
		stepKey(c, at) {
			if (c < " ") {
				this.fail();
				return;
			}
			if (this.#escape) {
				this.#escape = false;
				return;
			}
			if (c === "\\") {
				this.#escape = true;
				this.#keyEscaped = true;
				return;
			}
			if (c !== "\"") return;
			const raw = this.slice(this.#keyStart, at);
			if (this.#keyEscaped) try {
				this.#key = JSON.parse(`"${raw}"`);
			} catch (_error) {
				this.fail();
				return;
			}
			else this.#key = raw;
			this.#mode = "colon";
		}
		open(entry) {
			if (!this.#entries.has(this.#key)) this.#order.push(this.#key);
			this.#entries.set(this.#key, entry);
			this.#current = entry;
		}
		beginValue(c, at) {
			if (isWhitespace(c)) return;
			if (c === "\"") {
				this.open({
					kind: "string",
					start: at + 1,
					end: -1,
					needsDecoding: false,
					invalidAt: void 0,
					length: void 0,
					text: void 0,
					prefixes: void 0
				});
				this.#escape = false;
				this.#mode = "string";
				return;
			}
			if (c === "}" || c === "," || c === ":" || c === "]") {
				this.fail();
				return;
			}
			this.open({
				kind: "value",
				start: at,
				end: -1,
				parsed: void 0,
				invalid: false
			});
			if (c === "{" || c === "[") {
				this.#mode = "nested";
				this.#nestedEnds = [c === "{" ? "}" : "]"];
				this.#nestedInString = false;
				this.#escape = false;
				return;
			}
			this.#mode = "scalar";
		}
		stepScalar(c, at) {
			if (c !== "," && c !== "}" && !isWhitespace(c)) return;
			this.closeValue(at);
			this.#mode = c === "," ? "key-only" : c === "}" ? "closed" : "comma-or-end";
		}
		stepNested(c, at) {
			if (this.#nestedInString) {
				this.#nestedInString = false;
				return;
			}
			if (c === "\"") {
				this.#nestedInString = true;
				return;
			}
			if (c === "{" || c === "[") {
				this.#nestedEnds.push(c === "{" ? "}" : "]");
				return;
			}
			if (c === "}" || c === "]") {
				if (this.#nestedEnds.pop() !== c) {
					this.fail();
					return;
				}
				if (this.#nestedEnds.length === 0) {
					this.closeValue(at + 1);
					this.#mode = "comma-or-end";
				}
			}
		}
		closeValue(end) {
			const entry = this.#current;
			entry.end = end;
			this.#current = null;
		}
	};
	/** Duplicate-install-safe JSON and immutable-value helpers. @module @deepseek-ai/dsh-util-values */
	/**
	* Mark an unreachable closed-union branch.
	* @param value - impossible value; an unhandled typed variant fails at the call site.
	* @param context - optional switch-site label included in the failure message.
	* @returns never; a runtime value that escaped its type always throws.
	*/
	function assertNever(value, context) {
		const rendered = JSON.stringify(value) ?? String(value);
		throw new Error(`unreachable variant${context ? ` in ${context}` : ""}: ${rendered}`);
	}

// ../../node_modules/.bun/@deepseek-ai+dsh-api-gateway@0.4.0-rc.1+ffa9ee0ffe6ea9dc/node_modules/@deepseek-ai/dsh-api-gateway/lib/types/stream-protocol.js
/** Exact WebSocket route carrying every Typert Remote stream. */
	const REMOTE_STREAM_MUX_PATH = "/api/remote.mux";
	/** Gateway-internal logical stream carrying application-selected Cordis events. */
	const REMOTE_EVENT_STREAM_ENDPOINT = "$events";
	/** Gateway-internal unary endpoint returning one Client Remote Event outcome. */
	const REMOTE_EVENT_RESULT_ENDPOINT = "$events/result";
	/** Empty standard Remote payload used to open the forwarded-event stream. */
	const REMOTE_EVENT_STREAM_PAYLOAD = { args: {} };
	/** Discriminator for the first item proving the Host event source is ready. */
	const REMOTE_EVENT_STREAM_READY = { type: "ready" };

// ../../node_modules/.bun/@deepseek-ai+dsh-client-file-upload@0.4.0-rc.1+ffa9ee0ffe6ea9dc/node_modules/@deepseek-ai/dsh-client-file-upload/src/protocol.ts
/** Authenticated raw-byte route owned by the file-upload service. */
	const FILE_UPLOAD_PATH = "/api/session/uploadFileBinary";
	/**
	* Browser-relative form of {@link FILE_UPLOAD_PATH}; see
	* scripts/verify-client-route-resolution.ts.
	*/
	const FILE_UPLOAD_ROUTE = FILE_UPLOAD_PATH.slice(1);

// src/transport.ts
/**
	* Browser transport router that lets remote DSH Sessions open in the built-in
	* conversation UI. It wraps the client's `__DSH_TRANSPORT__` fetch and
	* `/api/remote.mux` WebSocket, routing virtual Session ids to the hub.
	*/
	const ID_KEYS = [
		"sessionId",
		"agentId",
		"parentSessionId",
		"childSessionId",
		"parentSession",
		"workspaceFileScopeId",
		"workspaceId",
		"environmentId",
		"defaultEnvironmentId",
		"sessionIds",
		"archivedSessionIds",
		"pinnedSessionIds",
		"newlyArchivedSessionIds",
		"workspaceIds",
		"beforeWorkspaceId",
		"beforeSessionId",
		"childId",
		"documentId",
		"jobId",
		"runId"
	];
	const ID_KEY_SET = new Set(ID_KEYS);
	const API_MARKER = "/api/";
	const MAX_REMOTE_EVENT_PENDING = 1e3;
	const MAX_COMPOSED_PENDING = 1e3;
	function isRecord(value) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	function combineSignalWithTimeout(signal, timeoutMs) {
		const signals = [];
		if (signal !== void 0 && signal !== null) signals.push(signal);
		if (Number.isFinite(timeoutMs) && timeoutMs > 0 && typeof AbortSignal.timeout === "function") signals.push(AbortSignal.timeout(timeoutMs));
		if (signals.length === 0) return void 0;
		if (signals.length === 1) return signals[0];
		if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
		return signals[0];
	}
	function retryableStreamStatus(status) {
		return status >= 500 || status === 408 || status === 429;
	}
	function randomConnectionId() {
		const globals = globalThis;
		return `mhh-events-${typeof globals.crypto?.randomUUID === "function" ? globals.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
	}
	function randomStreamConnectionId() {
		const globals = globalThis;
		return `mhh-stream-${typeof globals.crypto?.randomUUID === "function" ? globals.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
	}
	function syntheticEventId(hostId, remoteEventId) {
		return `mhh:${hostId}:${remoteEventId}`;
	}
	function resolveUrl(input, baseURI) {
		if (input instanceof URL) return input;
		if (typeof input === "string") return new URL(input, baseURI);
		if (isRecord(input) && typeof input.url === "string") return new URL(input.url, baseURI);
		throw new TypeError("unsupported fetch input");
	}
	function endpointFromPathname(pathname) {
		const index = pathname.indexOf(API_MARKER);
		if (index === -1) return null;
		const endpoint = pathname.slice(index + 5);
		if (endpoint === "") return null;
		try {
			return decodeURIComponent(endpoint);
		} catch {
			return endpoint;
		}
	}
	/** Extract the endpoint after `/api/` from a request URL. */
	function parseApiEndpoint(input) {
		try {
			return endpointFromPathname((input instanceof URL ? input : new URL(input, "http://localhost/")).pathname);
		} catch {
			return null;
		}
	}
	function parseClientRequest(init) {
		const body = init?.body;
		if (typeof body !== "string") return null;
		let message;
		try {
			message = JSON.parse(body);
		} catch {
			return null;
		}
		if (!isRecord(message) || message.type !== "client-request") return null;
		if (typeof message.rpcId !== "string" || message.rpcId === "") return null;
		if (typeof message.method !== "string" || message.method === "") return null;
		return {
			type: "client-request",
			rpcId: message.rpcId,
			method: message.method,
			payload: message.payload
		};
	}
	const CONTENT_KEYS = /* @__PURE__ */ new Set([
		"content",
		"text",
		"arguments",
		"data",
		"meta",
		"payload",
		"records",
		"chunks",
		"output",
		"excerpt",
		"message",
		"reason",
		"title",
		"name",
		"label",
		"path",
		"description",
		"toolResults",
		"value",
		"snippet",
		"highlights",
		"query",
		"prompt",
		"input",
		"body",
		"cwd",
		"assistantStream"
	]);
	function isIdKey(key) {
		return ID_KEY_SET.has(key) || /(?:Id|Ids)$/.test(key) || key === "parentSession" || key === "childId";
	}
	function isContentKey(key) {
		return CONTENT_KEYS.has(key);
	}
	function collectVirtualRefsFromIdValue(value, out) {
		if (typeof value === "string") {
			const parsed = parseVirtualSessionId(value);
			if (parsed !== null) out.push(parsed);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) collectVirtualRefsFromIdValue(item, out);
			return;
		}
		if (!isRecord(value)) return;
		for (const raw of Object.values(value)) collectVirtualRefsFromIdValue(raw, out);
	}
	function collectVirtualRefs(value, out) {
		if (Array.isArray(value)) {
			for (const item of value) collectVirtualRefs(item, out);
			return;
		}
		if (!isRecord(value)) return;
		for (const [key, raw] of Object.entries(value)) if (isIdKey(key)) collectVirtualRefsFromIdValue(raw, out);
		else if (isContentKey(key)) continue;
		else collectVirtualRefs(raw, out);
	}
	function rewriteVirtualToRawIdValue(value, hostId) {
		if (typeof value === "string") {
			const parsed = parseVirtualSessionId(value);
			return parsed !== null && parsed.hostId === hostId ? parsed.sessionId : value;
		}
		if (Array.isArray(value)) return value.map((item) => rewriteVirtualToRawIdValue(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) out[key] = rewriteVirtualToRawIdValue(raw, hostId);
		return out;
	}
	function rewriteVirtualToRaw(value, hostId) {
		if (Array.isArray(value)) return value.map((item) => rewriteVirtualToRaw(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) if (isIdKey(key)) out[key] = rewriteVirtualToRawIdValue(raw, hostId);
		else if (isContentKey(key)) out[key] = raw;
		else out[key] = rewriteVirtualToRaw(raw, hostId);
		return out;
	}
	function toVirtualId(hostId, raw) {
		if (raw === "" || raw.startsWith("mhh:")) return raw;
		const virtual = virtualSessionId(hostId, raw);
		return virtual === "" ? raw : virtual;
	}
	function virtualizeStructured(value, hostId) {
		if (Array.isArray(value)) return value.map((item) => virtualizeStructured(item, hostId));
		if (!isRecord(value)) return value;
		const out = {};
		for (const [key, raw] of Object.entries(value)) {
			if (isContentKey(key)) {
				out[key] = raw;
				continue;
			}
			if (key === "subagentCatalog") {
				if (Array.isArray(raw)) out[key] = raw.map((entry) => isRecord(entry) && typeof entry.id === "string" ? {
					...entry,
					id: toVirtualId(hostId, entry.id)
				} : virtualizeStructured(entry, hostId));
				else out[key] = virtualizeStructured(raw, hostId);
				continue;
			}
			if (isIdKey(key)) {
				if (typeof raw === "string") out[key] = toVirtualId(hostId, raw);
				else if (Array.isArray(raw)) out[key] = raw.map((item) => typeof item === "string" ? toVirtualId(hostId, item) : virtualizeStructured(item, hostId));
				else out[key] = virtualizeStructured(raw, hostId);
				continue;
			}
			out[key] = virtualizeStructured(raw, hostId);
		}
		return out;
	}
	function virtualizeSessionWireHeader(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		for (const key of [
			"id",
			"sessionId",
			"parentSession",
			"parentSessionId",
			"childSessionId",
			"childId"
		]) if (typeof out[key] === "string") out[key] = toVirtualId(hostId, out[key]);
		return out;
	}
	function virtualizeSessionEventEntry(value, hostId) {
		if (!isRecord(value) || value.type !== "event" || !isRecord(value.event)) return value;
		const event = value.event;
		if (event.type !== "subagent/catalog" || !isRecord(event.data) || typeof event.data.childId !== "string") return value;
		return {
			...value,
			event: {
				...event,
				data: {
					...event.data,
					childId: toVirtualId(hostId, event.data.childId)
				}
			}
		};
	}
	function virtualizeProjectionBaseline(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		if (isRecord(out.values)) out.values = virtualizeStructured(out.values, hostId);
		return out;
	}
	function virtualizeSessionFollowSnapshot(value, hostId) {
		if (!isRecord(value)) return value;
		const snapshot = value;
		const out = { ...snapshot };
		if (isRecord(snapshot.header)) out.header = virtualizeSessionWireHeader(snapshot.header, hostId);
		if (Array.isArray(snapshot.records)) out.records = snapshot.records.map((record) => virtualizeSessionEventEntry(record, hostId));
		if (isRecord(snapshot.projections)) out.projections = virtualizeProjectionBaseline(snapshot.projections, hostId);
		return out;
	}
	function virtualizeSessionEventsPage(value, hostId) {
		if (!isRecord(value)) return value;
		const out = { ...value };
		if (Array.isArray(out.records)) out.records = out.records.map((record) => virtualizeSessionEventEntry(record, hostId));
		return out;
	}
	function virtualizeJobView(value, hostId) {
		if (!isRecord(value)) return value;
		const job = value;
		const out = { ...job };
		if (typeof job.id === "string") out.id = toVirtualId(hostId, job.id);
		if (typeof job.owner === "string") out.owner = toVirtualId(hostId, job.owner);
		return out;
	}
	function virtualizeJobStreamValue(value, hostId) {
		if (!isRecord(value)) return value;
		const frame = value;
		const out = { ...frame };
		if ("jobs" in frame && Array.isArray(frame.jobs)) out.jobs = frame.jobs.map((job) => virtualizeJobView(job, hostId));
		if ("job" in frame && isRecord(frame.job)) out.job = virtualizeJobView(frame.job, hostId);
		return out;
	}
	function virtualizeStreamValue(value, hostId, endpoint = "") {
		if (endpoint.startsWith("job/")) return virtualizeJobStreamValue(value, hostId);
		if (endpoint.startsWith("officePreview/")) return virtualizeStructured(value, hostId);
		if (endpoint.startsWith("toolResults/")) return virtualizeStructured(value, hostId);
		if (endpoint === "sessionAutoResume/watch") return virtualizeStructured(value, hostId);
		if (!isRecord(value) || typeof value.type !== "string") return value;
		if (value.type === "snapshot") return virtualizeSessionFollowSnapshot(value, hostId);
		if (value.type === "event") return virtualizeSessionEventEntry(value, hostId);
		return value;
	}
	function virtualizeRpcValue(endpoint, value, hostId) {
		if (endpoint === "session/events") return virtualizeSessionEventsPage(value, hostId);
		if (endpoint.startsWith("job/")) return virtualizeJobStreamValue(value, hostId);
		return virtualizeStructured(value, hostId);
	}
	function normalizeRpcError(raw, fallbackCode, fallbackMessage) {
		const record = isRecord(raw) ? raw : {};
		return {
			code: typeof record.code === "string" && record.code !== "" ? record.code : fallbackCode,
			message: typeof record.message === "string" && record.message !== "" ? record.message : typeof record.detail === "string" && record.detail !== "" ? record.detail : fallbackMessage,
			details: isRecord(record.details) ? record.details : {}
		};
	}
	function failureResult(code, message, details = {}) {
		return {
			ok: false,
			error: {
				code,
				message,
				details
			}
		};
	}
	function virtualizeRpcError(error, hostId) {
		return {
			...error,
			details: virtualizeStructured(error.details, hostId)
		};
	}
	function responseHeaders(source) {
		const headers = new Headers(source);
		headers.delete("content-length");
		headers.delete("content-encoding");
		headers.delete("transfer-encoding");
		return headers;
	}
	function rebuiltResponse(source, text) {
		if (source.status === 204 || source.status === 304) return new Response(null, {
			status: source.status,
			statusText: source.statusText,
			headers: responseHeaders(source.headers)
		});
		return new Response(text, {
			status: source.status,
			statusText: source.statusText,
			headers: responseHeaders(source.headers)
		});
	}
	function collectRemoteSessionItems(hosts) {
		const items = [];
		for (const host of hosts) {
			if (!isRecord(host) || typeof host.id !== "string" || host.id === "" || !Array.isArray(host.items)) continue;
			const hostItems = [];
			for (const raw of host.items) {
				if (!isRecord(raw) || typeof raw.sessionId !== "string" || raw.sessionId === "") continue;
				const summary = raw;
				hostItems.push(virtualizeStructured(summary, host.id));
			}
			hostItems.sort((left, right) => {
				const l = typeof left.updatedAt === "number" && Number.isFinite(left.updatedAt) ? left.updatedAt : 0;
				return (typeof right.updatedAt === "number" && Number.isFinite(right.updatedAt) ? right.updatedAt : 0) - l;
			});
			items.push(...hostItems);
		}
		items.sort((left, right) => {
			const l = isRecord(left) && typeof left.updatedAt === "number" && Number.isFinite(left.updatedAt) ? left.updatedAt : 0;
			return (isRecord(right) && typeof right.updatedAt === "number" && Number.isFinite(right.updatedAt) ? right.updatedAt : 0) - l;
		});
		return items;
	}
	function jsonServerResponse(rpcId, result) {
		return new Response(JSON.stringify({
			type: "server-response",
			rpcId,
			result
		}), {
			status: 200,
			headers: {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store"
			}
		});
	}
	/** Create the transport router for the current page. */
	function createTransportRouter(options = {}) {
		const originalFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
		const WebSocketImpl = options.WebSocket ?? globalThis.WebSocket;
		const configuredBaseURI = typeof options.baseURI === "string" && options.baseURI !== "" ? options.baseURI : null;
		const currentBaseURI = () => {
			if (configuredBaseURI !== null) return configuredBaseURI;
			if (typeof document !== "undefined" && typeof document.baseURI === "string" && document.baseURI !== "") return document.baseURI;
			return "http://localhost/";
		};
		const apiRoot = (options.apiRoot ?? "/api/multi-host-hub").replace(/\/+$/, "");
		const hubUrl = (path) => new URL(`${apiRoot}${path}`, currentBaseURI()).href;
		const eventsRefreshMs = typeof options.eventsRefreshMs === "number" && Number.isFinite(options.eventsRefreshMs) ? Math.max(0, options.eventsRefreshMs) : 15e3;
		const eventsRetryMs = typeof options.eventsRetryMs === "number" && Number.isFinite(options.eventsRetryMs) ? Math.max(1, options.eventsRetryMs) : 2e3;
		const eventsRetryMaxMs = typeof options.eventsRetryMaxMs === "number" && Number.isFinite(options.eventsRetryMaxMs) ? Math.max(eventsRetryMs, options.eventsRetryMaxMs) : Math.max(eventsRetryMs, 3e4);
		const sessionsTimeoutMs = typeof options.sessionsTimeoutMs === "number" && Number.isFinite(options.sessionsTimeoutMs) ? Math.max(1, options.sessionsTimeoutMs) : 6e3;
		const eventsHostsTimeoutMs = typeof options.eventsHostsTimeoutMs === "number" && Number.isFinite(options.eventsHostsTimeoutMs) ? Math.max(1, options.eventsHostsTimeoutMs) : 5e3;
		const baselineTimeoutOption = options.baselineTimeoutMs ?? options.streamBaselineTimeoutMs;
		const baselineTimeoutMs = typeof baselineTimeoutOption === "number" && Number.isFinite(baselineTimeoutOption) ? Math.max(1, baselineTimeoutOption) : 2e3;
		const eventMap = /* @__PURE__ */ new Map();
		const workspacePathOwners = /* @__PURE__ */ new Map();
		const localWorkspacePathOwners = /* @__PURE__ */ new Map();
		const ownerHostEntries = (owner, hostId) => {
			let hosts = workspacePathOwners.get(owner);
			if (hosts === void 0) {
				hosts = /* @__PURE__ */ new Map();
				workspacePathOwners.set(owner, hosts);
			}
			let entries = hosts.get(hostId);
			if (entries === void 0) {
				entries = /* @__PURE__ */ new Map();
				hosts.set(hostId, entries);
			}
			return entries;
		};
		const setOwnerHostWorkspacePath = (owner, hostId, key, paths) => {
			const entries = ownerHostEntries(owner, hostId);
			const set = /* @__PURE__ */ new Set();
			for (const path of paths) if (path !== "") set.add(path);
			if (set.size === 0) entries.delete(key);
			else entries.set(key, set);
		};
		const removeOwnerHostWorkspacePath = (owner, hostId, key) => {
			const hosts = workspacePathOwners.get(owner);
			const entries = hosts?.get(hostId);
			if (hosts === void 0 || entries === void 0) return;
			entries.delete(key);
			if (entries.size === 0) {
				hosts.delete(hostId);
				if (hosts.size === 0) workspacePathOwners.delete(owner);
			}
		};
		const clearOwnerHostWorkspacePaths = (owner, hostId) => {
			const hosts = workspacePathOwners.get(owner);
			if (hosts === void 0) return;
			hosts.delete(hostId);
			if (hosts.size === 0) workspacePathOwners.delete(owner);
		};
		const releaseOwnerWorkspacePaths = (owner) => {
			workspacePathOwners.delete(owner);
			localWorkspacePathOwners.delete(owner);
		};
		const hostForResourcePath = (path) => {
			for (const hosts of workspacePathOwners.values()) for (const [hostId, entries] of hosts) for (const paths of entries.values()) if (paths.has(path)) return hostId;
			return null;
		};
		const isLocalWorkspaceResourcePath = (path) => {
			for (const paths of localWorkspacePathOwners.values()) if (paths.has(path)) return true;
			return false;
		};
		const workspacePathKey = (workspaceId) => `w:${typeof workspaceId === "string" ? workspaceId : ""}`;
		const environmentPathKey = (environmentId) => `e:${typeof environmentId === "string" ? environmentId : ""}`;
		const workspaceResourcePaths = (workspace) => {
			if (!isRecord(workspace) || typeof workspace.path !== "string" || workspace.path === "") return [];
			return [workspace.path];
		};
		const environmentResourcePaths = (environment) => {
			if (!isRecord(environment) || !Array.isArray(environment.resources)) return [];
			const paths = [];
			for (const resource of environment.resources) if (isRecord(resource) && typeof resource.path === "string" && resource.path !== "") paths.push(resource.path);
			return paths;
		};
		const replaceOwnerHostWorkspacePaths = (owner, hostId, workspaces, environments) => {
			clearOwnerHostWorkspacePaths(owner, hostId);
			for (const workspace of workspaces) {
				if (!isRecord(workspace)) continue;
				setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace));
			}
			for (const environment of environments) {
				if (!isRecord(environment)) continue;
				setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment));
			}
		};
		const upsertOwnerHostWorkspacePath = (owner, hostId, workspace) => {
			if (!isRecord(workspace)) return;
			setOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspace.workspaceId), workspaceResourcePaths(workspace));
		};
		const removeOwnerHostWorkspacePathById = (owner, hostId, workspaceId) => {
			removeOwnerHostWorkspacePath(owner, hostId, workspacePathKey(workspaceId));
		};
		const upsertOwnerHostEnvironmentPath = (owner, hostId, environment) => {
			if (!isRecord(environment)) return;
			setOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environment.environmentId), environmentResourcePaths(environment));
		};
		const removeOwnerHostEnvironmentPath = (owner, hostId, environmentId) => {
			removeOwnerHostWorkspacePath(owner, hostId, environmentPathKey(environmentId));
		};
		const setLocalWorkspacePaths = (owner, workspaces, environments) => {
			const paths = /* @__PURE__ */ new Set();
			for (const workspace of workspaces) for (const path of workspaceResourcePaths(workspace)) paths.add(path);
			for (const environment of environments) for (const path of environmentResourcePaths(environment)) paths.add(path);
			if (paths.size === 0) localWorkspacePathOwners.delete(owner);
			else localWorkspacePathOwners.set(owner, paths);
		};
		const setLocalWorkspacePathsFromSource = (owner, source) => {
			setLocalWorkspacePaths(owner, [...source.items.values()], [...source.environments.values()]);
		};
		const handleSessionList = async (input, init, request) => {
			const hubSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs);
			const hubItemsPromise = (async () => {
				try {
					const hubInit = {
						method: "GET",
						headers: { accept: "application/json" },
						cache: "no-store"
					};
					if (hubSignal !== void 0) hubInit.signal = hubSignal;
					const response = await originalFetch(hubUrl("/transport/sessions"), hubInit);
					if (!response.ok) return null;
					const data = await response.json();
					if (!isRecord(data) || !Array.isArray(data.hosts)) return null;
					return collectRemoteSessionItems(data.hosts);
				} catch {
					return null;
				}
			})();
			let local;
			let text;
			try {
				local = await originalFetch(input, init);
				text = await local.text();
			} catch (error) {
				const remoteItems = await hubItemsPromise;
				if (remoteItems === null) throw error;
				return jsonServerResponse(request.rpcId, {
					ok: true,
					value: { items: remoteItems }
				});
			}
			const remoteItems = await hubItemsPromise;
			const localOnly = () => rebuiltResponse(local, text);
			if (!local.ok) return localOnly();
			let envelope;
			try {
				envelope = JSON.parse(text);
			} catch {
				return localOnly();
			}
			if (!isRecord(envelope) || envelope.type !== "server-response" || envelope.rpcId !== request.rpcId) return localOnly();
			const result = envelope.result;
			if (!isRecord(result) || result.ok !== true) return localOnly();
			const value = result.value;
			if (!isRecord(value) || !Array.isArray(value.items)) return localOnly();
			if (remoteItems === null) return localOnly();
			const merged = {
				...envelope,
				rpcId: request.rpcId,
				result: {
					...result,
					value: {
						...value,
						items: [...value.items, ...remoteItems]
					}
				}
			};
			return new Response(JSON.stringify(merged), {
				status: local.status,
				statusText: local.statusText,
				headers: responseHeaders(local.headers)
			});
		};
		const callHubRpc = async (request, hostId, args, signal, connectionId) => {
			let response;
			try {
				const body = {
					hostId,
					endpoint: request.method,
					args
				};
				if (connectionId !== void 0) body.connectionId = connectionId;
				const init = {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify(body)
				};
				if (signal !== void 0 && signal !== null) init.signal = signal;
				response = await originalFetch(hubUrl("/transport/rpc"), init);
			} catch (error) {
				if (signal?.aborted === true) throw error;
				return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", error instanceof Error ? error.message : String(error)));
			}
			if (!response.ok) {
				let data = null;
				try {
					data = await response.json();
				} catch {}
				const hubError = isRecord(data) && isRecord(data.error) ? data.error : null;
				const detail = hubError === null ? "" : [hubError.code, hubError.message ?? hubError.detail].filter((value) => typeof value === "string" && value !== "").join(": ");
				const code = hubError !== null && typeof hubError.code === "string" && hubError.code !== "" ? hubError.code : "mhh/carrier";
				return jsonServerResponse(request.rpcId, failureResult(code, `HTTP ${response.status}${detail === "" ? "" : `: ${detail}`}`));
			}
			let data;
			try {
				data = await response.json();
			} catch {
				return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", "invalid hub response"));
			}
			if (!isRecord(data) || typeof data.ok !== "boolean") return jsonServerResponse(request.rpcId, failureResult("mhh/carrier", "invalid hub response"));
			if (data.ok === true) return jsonServerResponse(request.rpcId, {
				ok: true,
				value: virtualizeRpcValue(request.method, data.value, hostId)
			});
			return jsonServerResponse(request.rpcId, {
				ok: false,
				error: virtualizeRpcError(normalizeRpcError(data.error, "remote-error", "remote call failed"), hostId)
			});
		};
		const handleEventsResult = async (input, init, request) => {
			const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null;
			if (args === null) return originalFetch(input, init);
			const eventId = args.eventId;
			if (typeof eventId !== "string" || eventId === "") return originalFetch(input, init);
			const entry = eventMap.get(eventId);
			if (entry === void 0) return originalFetch(input, init);
			eventMap.delete(eventId);
			if (entry.remoteClientId === null || entry.remoteClientId.length === 0) return jsonServerResponse(request.rpcId, failureResult("events/unavailable", "events connection is not ready"));
			const rewritten = {
				clientId: entry.remoteClientId,
				eventId: entry.remoteEventId,
				outcome: args.outcome
			};
			return callHubRpc(request, entry.hostId, rewritten, init?.signal, entry.connectionId);
		};
		const handleOfficePreviewAvailability = async (input, init, request) => {
			const readLocal = async () => {
				try {
					const response = await originalFetch(input, init);
					if (!response.ok) return false;
					const text = await response.text();
					let envelope;
					try {
						envelope = JSON.parse(text);
					} catch {
						return false;
					}
					if (!isRecord(envelope) || envelope.type !== "server-response" || envelope.rpcId !== request.rpcId) return false;
					const result = envelope.result;
					if (!isRecord(result) || result.ok !== true) return false;
					if (!isRecord(result.value)) return false;
					return result.value.local === true;
				} catch {
					return false;
				}
			};
			const readRemotes = async () => {
				const hostIds = [];
				try {
					const hostsSignal = combineSignalWithTimeout(init?.signal, eventsHostsTimeoutMs);
					const hostsInit = {
						method: "GET",
						headers: { accept: "application/json" },
						cache: "no-store"
					};
					if (hostsSignal !== void 0) hostsInit.signal = hostsSignal;
					const response = await originalFetch(hubUrl("/hosts"), hostsInit);
					if (response.ok) {
						const data = await response.json();
						if (isRecord(data) && Array.isArray(data.hosts)) {
							const seen = /* @__PURE__ */ new Set();
							for (const host of data.hosts) {
								if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
								if (seen.has(host.id)) continue;
								seen.add(host.id);
								hostIds.push(host.id);
							}
						}
					}
				} catch {}
				return Promise.all(hostIds.map(async (hostId) => {
					try {
						const rpcSignal = combineSignalWithTimeout(init?.signal, sessionsTimeoutMs);
						const rpcInit = {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/json"
							},
							body: JSON.stringify({
								hostId,
								endpoint: "officePreview/availability",
								args: {}
							})
						};
						if (rpcSignal !== void 0) rpcInit.signal = rpcSignal;
						const response = await originalFetch(hubUrl("/transport/rpc"), rpcInit);
						if (!response.ok) return false;
						const data = await response.json();
						if (!isRecord(data) || data.ok !== true || !isRecord(data.value)) return false;
						return data.value.local === true;
					} catch {
						return false;
					}
				}));
			};
			const [local, remotes] = await Promise.all([readLocal(), readRemotes()]);
			return jsonServerResponse(request.rpcId, {
				ok: true,
				value: { local: local || remotes.some(Boolean) }
			});
		};
		const handleAutoResumeDecide = async (input, init, request, args) => {
			const wrapped = isRecord(args.decision);
			const decision = wrapped ? args.decision : args;
			const fields = [
				"resume",
				"dismiss",
				"acknowledge"
			];
			const local = {};
			const byHost = /* @__PURE__ */ new Map();
			let hasLocal = false;
			let hasRemote = false;
			for (const field of fields) {
				const raw = decision[field];
				if (!Array.isArray(raw)) continue;
				const localItems = [];
				for (const item of raw) {
					if (typeof item !== "string") continue;
					const parsed = parseVirtualSessionId(item);
					if (parsed === null) {
						localItems.push(item);
						hasLocal = true;
						continue;
					}
					hasRemote = true;
					let group = byHost.get(parsed.hostId);
					if (group === void 0) {
						group = {};
						byHost.set(parsed.hostId, group);
					}
					const list = Array.isArray(group[field]) ? group[field] : [];
					list.push(parsed.sessionId);
					group[field] = list;
				}
				if (localItems.length > 0) local[field] = localItems;
			}
			if (!hasLocal && !hasRemote) return originalFetch(input, init);
			const buildDecision = (source) => {
				const out = { ...decision };
				out.resume = Array.isArray(source.resume) ? source.resume : [];
				out.dismiss = Array.isArray(source.dismiss) ? source.dismiss : [];
				if (Array.isArray(decision.acknowledge)) out.acknowledge = Array.isArray(source.acknowledge) ? source.acknowledge : [];
				return out;
			};
			const buildArgs = (source) => {
				const built = buildDecision(source);
				return wrapped ? {
					...args,
					decision: built
				} : built;
			};
			const readResult = (data) => {
				if (!isRecord(data) || !isRecord(data.result)) return {
					ok: false,
					error: normalizeRpcError(null, "mhh/carrier", "invalid response")
				};
				const result = data.result;
				if (result.ok === true) return { ok: true };
				return {
					ok: false,
					error: normalizeRpcError(result.error, "remote-error", "remote call failed")
				};
			};
			const tasks = [];
			if (hasLocal) tasks.push((async () => {
				try {
					const payloadRecord = isRecord(request.payload) ? request.payload : {};
					const body = JSON.stringify({
						type: "client-request",
						rpcId: request.rpcId,
						method: request.method,
						payload: {
							...payloadRecord,
							args: buildArgs(local)
						}
					});
					const response = await originalFetch(input, {
						...init ?? {},
						body
					});
					if (!response.ok) return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", `HTTP ${response.status}`)
					};
					let data;
					try {
						data = await response.json();
					} catch {
						return {
							ok: false,
							error: normalizeRpcError(null, "mhh/carrier", "invalid local response")
						};
					}
					return readResult(data);
				} catch (error) {
					if (init?.signal?.aborted === true) throw error;
					return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", error instanceof Error ? error.message : String(error))
					};
				}
			})());
			for (const [hostId, group] of byHost) tasks.push((async () => {
				const response = await callHubRpc(request, hostId, buildArgs(group), init?.signal);
				let data;
				try {
					data = await response.json();
				} catch {
					return {
						ok: false,
						error: normalizeRpcError(null, "mhh/carrier", "invalid hub response")
					};
				}
				return readResult(data);
			})());
			const failure = (await Promise.all(tasks)).find((result) => !result.ok);
			if (failure !== void 0) return jsonServerResponse(request.rpcId, {
				ok: false,
				error: failure.error
			});
			return jsonServerResponse(request.rpcId, {
				ok: true,
				value: void 0
			});
		};
		const fetch = async (input, init) => {
			let endpoint;
			try {
				endpoint = endpointFromPathname(resolveUrl(input, currentBaseURI()).pathname);
			} catch {
				return originalFetch(input, init);
			}
			if (endpoint === null) return originalFetch(input, init);
			const request = parseClientRequest(init);
			if (request === null) return originalFetch(input, init);
			if (request.method === "session/list") return handleSessionList(input, init, request);
			if (endpoint === "$events/result" && request.method === "$events/result") return handleEventsResult(input, init, request);
			if (request.method === "officePreview/availability") return handleOfficePreviewAvailability(input, init, request);
			const args = isRecord(request.payload) && isRecord(request.payload.args) ? request.payload.args : null;
			if (args === null) return originalFetch(input, init);
			if (request.method === "sessionAutoResume/decide") return handleAutoResumeDecide(input, init, request, args);
			if (request.method === "workspace/checkResources") {
				const requestRecord = isRecord(args.request) ? args.request : args;
				const resources = Array.isArray(requestRecord.resources) ? requestRecord.resources : [];
				const paths = [];
				for (const resource of resources) {
					if (!isRecord(resource) || typeof resource.path !== "string" || resource.path === "") continue;
					paths.push(resource.path);
				}
				let targetHost = null;
				if (!paths.some((path) => isLocalWorkspaceResourcePath(path))) for (const path of paths) {
					targetHost = hostForResourcePath(path);
					if (targetHost !== null) break;
				}
				if (targetHost !== null) return callHubRpc(request, targetHost, rewriteVirtualToRaw(args, targetHost), init?.signal);
			}
			const refs = [];
			collectVirtualRefs(args, refs);
			if (refs.length === 0) return originalFetch(input, init);
			const hostIds = new Set(refs.map((ref) => ref.hostId));
			if (hostIds.size > 1) return jsonServerResponse(request.rpcId, failureResult("mhh/mixed-hosts", "virtual session ids from multiple hosts"));
			const hostId = [...hostIds][0];
			return callHubRpc(request, hostId, rewriteVirtualToRaw(args, hostId), init?.signal);
		};
		const uploadFetch = async (input, init) => {
			let url;
			try {
				url = resolveUrl(input, currentBaseURI());
			} catch {
				return originalFetch(input, init);
			}
			if (!url.pathname.endsWith("/api/session/uploadFileBinary")) return originalFetch(input, init);
			const sessionId = url.searchParams.get("sessionId");
			if (sessionId === null || sessionId === "") return originalFetch(input, init);
			const parsed = parseVirtualSessionId(sessionId);
			if (parsed === null) return originalFetch(input, init);
			const target = new URL(hubUrl("/transport/upload"));
			target.searchParams.set("hostId", parsed.hostId);
			target.searchParams.set("sessionId", parsed.sessionId);
			const name = url.searchParams.get("name");
			if (name !== null) target.searchParams.set("name", name);
			const mediaType = url.searchParams.get("mediaType");
			if (mediaType !== null) target.searchParams.set("mediaType", mediaType);
			const forward = { ...init ?? {} };
			forward.method = init?.method ?? "POST";
			if (forward.duplex === void 0 && typeof ReadableStream !== "undefined" && init?.body instanceof ReadableStream) forward.duplex = "half";
			return originalFetch(target.toString(), forward);
		};
		const createMuxSocket = (url) => {
			if (typeof WebSocketImpl !== "function") throw new TypeError("WebSocket is not available");
			const real = new WebSocketImpl(url);
			const listeners = {
				open: [],
				error: [],
				close: [],
				message: []
			};
			const remoteStreams = /* @__PURE__ */ new Map();
			const remoteStreamIds = /* @__PURE__ */ new Set();
			const uplinkChains = /* @__PURE__ */ new Map();
			let socketClosed = false;
			const removeListener = (type, handler) => {
				const list = listeners[type];
				const index = list.findIndex((entry) => entry.handler === handler);
				if (index !== -1) list.splice(index, 1);
			};
			const addListener = (type, handler, options) => {
				if (typeof handler !== "function") return;
				const list = listeners[type];
				if (list.some((entry) => entry.handler === handler)) return;
				list.push({
					handler,
					once: options?.once === true
				});
			};
			const dispatch = (type, event) => {
				for (const entry of [...listeners[type]]) {
					if (!listeners[type].includes(entry)) continue;
					if (entry.once) removeListener(type, entry.handler);
					try {
						entry.handler(event);
					} catch {}
				}
			};
			const emitMessage = (frame) => {
				if (socketClosed) return;
				dispatch("message", { data: JSON.stringify(frame) });
			};
			const abortRemoteStreams = () => {
				for (const [streamId, entry] of remoteStreams) {
					entry.closed = true;
					remoteStreamIds.delete(streamId);
					try {
						entry.controller.abort();
					} catch {}
				}
				remoteStreams.clear();
				uplinkChains.clear();
			};
			const remoteEvents = /* @__PURE__ */ new Map();
			const remoteEventHosts = /* @__PURE__ */ new Map();
			let eventsStreamId = null;
			let localEventsReady = false;
			let pendingEventFrames = [];
			let eventsRefreshTimer = null;
			let eventsRefreshPending = null;
			let eventsGeneration = 0;
			let eventsHostsController = null;
			const abortEventsHostsRefresh = () => {
				const controller = eventsHostsController;
				eventsHostsController = null;
				if (controller === null) return;
				try {
					controller.abort();
				} catch {}
			};
			const clearEventState = () => {
				if (eventsRefreshTimer !== null) {
					clearInterval(eventsRefreshTimer);
					eventsRefreshTimer = null;
				}
				abortEventsHostsRefresh();
				eventsRefreshPending = null;
				eventsGeneration += 1;
				if (eventsStreamId !== null) remoteStreamIds.delete(eventsStreamId);
				eventsStreamId = null;
				localEventsReady = false;
				pendingEventFrames = [];
			};
			const abortRemoteEvents = () => {
				for (const host of [...remoteEventHosts.values()]) stopRemoteEventHost(host, false);
				remoteEventHosts.clear();
				const owned = /* @__PURE__ */ new Set();
				for (const entry of [...remoteEvents.values()]) {
					owned.add(entry.connectionId);
					entry.closed = true;
					try {
						entry.controller.abort();
					} catch {}
				}
				remoteEvents.clear();
				for (const [eventId, mapped] of [...eventMap]) if (owned.has(mapped.connectionId)) eventMap.delete(eventId);
			};
			const warnRemoteEvents = (message) => {
				try {
					if (typeof console !== "undefined" && typeof console.warn === "function") console.warn(`multi-host-hub: ${message}`);
				} catch {}
			};
			const emitEventValue = (value) => {
				const streamId = eventsStreamId;
				if (streamId === null || socketClosed) return;
				const frame = {
					type: "item",
					streamId,
					value
				};
				if (localEventsReady) emitMessage(frame);
				else if (pendingEventFrames.length < MAX_REMOTE_EVENT_PENDING) pendingEventFrames.push(frame);
			};
			const flushEventFrames = () => {
				if (!localEventsReady || socketClosed) return;
				const frames = pendingEventFrames;
				pendingEventFrames = [];
				for (const frame of frames) emitMessage(frame);
			};
			const clearRemoteEventRetry = (host) => {
				if (host.retryTimer === null) return;
				clearTimeout(host.retryTimer);
				host.retryTimer = null;
			};
			const finishRemoteEventConnection = (entry, reason, options = {}) => {
				if (entry.closed) return;
				entry.closed = true;
				entry.pending = [];
				if (remoteEvents.get(entry.connectionId) === entry) remoteEvents.delete(entry.connectionId);
				const cancelled = [];
				for (const [eventId, mapped] of [...eventMap]) {
					if (mapped.connectionId !== entry.connectionId) continue;
					eventMap.delete(eventId);
					cancelled.push(eventId);
				}
				if (options.notify !== false) for (const eventId of cancelled) emitEventValue({
					type: "cancel",
					eventId
				});
				if (reason !== "") warnRemoteEvents(reason);
				const host = remoteEventHosts.get(entry.hostId);
				if (host !== void 0 && host.entry === entry) host.entry = null;
				if (options.reconnect !== false && host !== void 0 && !host.stopped && !socketClosed && eventsStreamId === host.streamId) scheduleRemoteEventReconnect(host);
			};
			const stopRemoteEventHost = (host, notify) => {
				if (host.stopped) return;
				host.stopped = true;
				clearRemoteEventRetry(host);
				const entry = host.entry;
				host.entry = null;
				if (entry !== null) {
					finishRemoteEventConnection(entry, "", {
						reconnect: false,
						notify
					});
					try {
						entry.controller.abort();
					} catch {}
				}
				remoteEventHosts.delete(host.hostId);
			};
			const scheduleRemoteEventReconnect = (host) => {
				if (host.stopped || host.retryTimer !== null) return;
				const delay = host.retryDelayMs;
				host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2);
				host.retryTimer = setTimeout(() => {
					host.retryTimer = null;
					if (host.stopped || socketClosed || eventsStreamId !== host.streamId) return;
					connectRemoteEventHost(host);
				}, delay);
			};
			const emitRemoteSessionEvent = (entry, event, args) => {
				if (!event.startsWith("api-session/")) return;
				let nextArgs;
				if (event === "api-session/added") {
					const summary = args[0];
					if (!isRecord(summary) || typeof summary.sessionId !== "string" || summary.sessionId === "") return;
					nextArgs = [virtualizeStructured(summary, entry.hostId), ...args.slice(1)];
				} else {
					const first = args[0];
					nextArgs = typeof first === "string" ? [toVirtualId(entry.hostId, first), ...args.slice(1)] : args;
				}
				emitEventValue({
					type: "emit",
					event,
					args: nextArgs
				});
			};
			const processRemoteEventValue = (entry, value) => {
				if (entry.closed || socketClosed) return;
				if (!isRecord(value) || typeof value.type !== "string") return;
				const frame = value;
				if (frame.type === "ready") {
					if (entry.remoteClientId !== null) return;
					if (typeof frame.clientId !== "string" || frame.clientId === "") return;
					entry.remoteClientId = frame.clientId;
					const host = remoteEventHosts.get(entry.hostId);
					if (host !== void 0 && host.entry === entry) host.retryDelayMs = eventsRetryMs;
					const queued = entry.pending;
					entry.pending = [];
					for (const queuedValue of queued) processRemoteEventValue(entry, queuedValue);
					return;
				}
				if (entry.remoteClientId === null) {
					if (entry.pending.length < MAX_REMOTE_EVENT_PENDING) entry.pending.push(frame);
					return;
				}
				if (frame.type === "emit") {
					if (typeof frame.event !== "string" || !Array.isArray(frame.args)) return;
					emitRemoteSessionEvent(entry, frame.event, frame.args);
					return;
				}
				if (frame.type === "waterfall") {
					if (frame.event !== "approval/request" && frame.event !== "user-questions/request") return;
					if (typeof frame.eventId !== "string" || frame.eventId === "") return;
					if (typeof frame.agentId !== "string" || frame.agentId === "") return;
					const eventId = syntheticEventId(entry.hostId, frame.eventId);
					const agentId = toVirtualId(entry.hostId, frame.agentId);
					if (agentId === "") return;
					eventMap.set(eventId, {
						hostId: entry.hostId,
						connectionId: entry.connectionId,
						remoteClientId: entry.remoteClientId,
						remoteEventId: frame.eventId
					});
					emitEventValue({
						type: "waterfall",
						event: frame.event,
						eventId,
						agentId,
						request: virtualizeStructured(frame.request, entry.hostId)
					});
					return;
				}
				if (frame.type === "cancel") {
					if (typeof frame.eventId !== "string" || frame.eventId === "") return;
					const eventId = syntheticEventId(entry.hostId, frame.eventId);
					const mapped = eventMap.get(eventId);
					if (mapped === void 0 || mapped.connectionId !== entry.connectionId) return;
					eventMap.delete(eventId);
					emitEventValue({
						type: "cancel",
						eventId
					});
				}
			};
			const connectRemoteEventHost = (host) => {
				if (host.stopped || host.entry !== null || socketClosed || eventsStreamId !== host.streamId) return;
				const streamId = host.streamId;
				const hostId = host.hostId;
				const connectionId = randomConnectionId();
				const controller = new AbortController();
				const entry = {
					hostId,
					connectionId,
					controller,
					remoteClientId: null,
					pending: [],
					closed: false
				};
				host.entry = entry;
				remoteEvents.set(connectionId, entry);
				const inactive = () => entry.closed || socketClosed || eventsStreamId !== streamId;
				(async () => {
					let response;
					try {
						response = await originalFetch(hubUrl("/transport/stream"), {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/x-ndjson"
							},
							body: JSON.stringify({
								hostId,
								endpoint: REMOTE_EVENT_STREAM_ENDPOINT,
								...REMOTE_EVENT_STREAM_PAYLOAD,
								connectionId
							}),
							signal: controller.signal
						});
					} catch (error) {
						if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`);
						return;
					}
					if (inactive()) {
						try {
							await response.body?.cancel();
						} catch {}
						return;
					}
					if (!response.ok) {
						let detail = `HTTP ${response.status}`;
						try {
							const data = await response.json();
							if (isRecord(data) && isRecord(data.error)) {
								const combined = [typeof data.error.code === "string" ? data.error.code : "", typeof data.error.message === "string" ? data.error.message : typeof data.error.detail === "string" ? data.error.detail : ""].filter((part) => part !== "").join(": ");
								if (combined !== "") detail = `${detail}: ${combined}`;
							}
						} catch {}
						if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${detail}`);
						return;
					}
					if (response.body === null) {
						if (!inactive()) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
						return;
					}
					const reader = response.body.getReader();
					const decoder = new TextDecoder();
					let buffer = "";
					let stop = false;
					const processLine = (line) => {
						const trimmed = line.trim();
						if (trimmed === "") return;
						let frame;
						try {
							frame = JSON.parse(trimmed);
						} catch {
							return;
						}
						if (!isRecord(frame) || typeof frame.type !== "string") return;
						if (frame.type === "item") {
							if (!("value" in frame)) return;
							processRemoteEventValue(entry, frame.value);
						} else if (frame.type === "error") {
							stop = true;
							const detail = [isRecord(frame.error) && typeof frame.error.code === "string" ? frame.error.code : "", isRecord(frame.error) && typeof frame.error.message === "string" ? frame.error.message : ""].filter((part) => part !== "").join(": ");
							finishRemoteEventConnection(entry, `events stream for ${hostId} failed${detail === "" ? "" : `: ${detail}`}`);
						} else if (frame.type === "end") {
							stop = true;
							finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
						}
					};
					try {
						while (!stop) {
							const chunk = await reader.read();
							if (chunk.done) break;
							if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
							let newline = buffer.indexOf("\n");
							while (newline !== -1) {
								const line = buffer.slice(0, newline);
								buffer = buffer.slice(newline + 1);
								processLine(line);
								if (stop) break;
								newline = buffer.indexOf("\n");
							}
							if (inactive()) break;
						}
						if (!stop && !inactive()) {
							buffer += decoder.decode();
							if (buffer.trim() !== "") processLine(buffer);
						}
					} catch (error) {
						if (!inactive() && !stop) finishRemoteEventConnection(entry, `events stream for ${hostId} failed: ${error instanceof Error ? error.message : String(error)}`);
					} finally {
						try {
							await reader.cancel();
						} catch {}
					}
					if (!inactive() && !stop) finishRemoteEventConnection(entry, `events stream for ${hostId} ended`);
				})();
			};
			const reconcileRemoteEventHosts = (streamId, hostIds) => {
				if (socketClosed || eventsStreamId !== streamId) return;
				const desired = new Set(hostIds);
				for (const [hostId, host] of [...remoteEventHosts]) {
					if (host.streamId === streamId && desired.has(hostId)) continue;
					stopRemoteEventHost(host, true);
				}
				for (const hostId of hostIds) {
					if (remoteEventHosts.has(hostId)) continue;
					const host = {
						hostId,
						streamId,
						entry: null,
						retryTimer: null,
						retryDelayMs: eventsRetryMs,
						stopped: false
					};
					remoteEventHosts.set(hostId, host);
					connectRemoteEventHost(host);
				}
			};
			const startRemoteEvents = (streamId) => {
				const generation = ++eventsGeneration;
				const refresh = () => {
					if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return;
					if (eventsRefreshPending === generation) return;
					eventsRefreshPending = generation;
					const controller = new AbortController();
					eventsHostsController = controller;
					const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs);
					(async () => {
						try {
							let hostIds = null;
							try {
								const init = {
									method: "GET",
									headers: { accept: "application/json" },
									cache: "no-store"
								};
								if (signal !== void 0) init.signal = signal;
								const response = await originalFetch(hubUrl("/hosts"), init);
								if (!response.ok) warnRemoteEvents(`could not list hosts for events stream: HTTP ${response.status}`);
								else {
									const data = await response.json();
									if (isRecord(data) && Array.isArray(data.hosts)) {
										const seen = /* @__PURE__ */ new Set();
										hostIds = [];
										for (const host of data.hosts) {
											if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
											if (seen.has(host.id)) continue;
											seen.add(host.id);
											hostIds.push(host.id);
										}
									}
								}
							} catch (error) {
								if (!socketClosed && eventsStreamId === streamId && eventsGeneration === generation) warnRemoteEvents(`could not list hosts for events stream: ${error instanceof Error ? error.message : String(error)}`);
							}
							if (socketClosed || eventsStreamId !== streamId || eventsGeneration !== generation) return;
							if (hostIds !== null) reconcileRemoteEventHosts(streamId, hostIds);
						} finally {
							if (eventsHostsController === controller) eventsHostsController = null;
							if (eventsRefreshPending === generation) eventsRefreshPending = null;
						}
					})();
				};
				refresh();
				if (eventsRefreshMs > 0) eventsRefreshTimer = setInterval(refresh, eventsRefreshMs);
			};
			const startRemoteStream = (streamId, hostId, endpoint, args) => {
				const controller = new AbortController();
				const connectionId = randomStreamConnectionId();
				const entry = {
					controller,
					cancelled: false,
					closed: false,
					hostId,
					connectionId,
					endpoint
				};
				remoteStreams.set(streamId, entry);
				remoteStreamIds.add(streamId);
				const finish = () => {
					if (remoteStreams.get(streamId) === entry) {
						remoteStreams.delete(streamId);
						remoteStreamIds.delete(streamId);
					}
				};
				const inactive = () => entry.cancelled || entry.closed || socketClosed;
				const sendFrame = (frame) => {
					if (inactive()) return;
					emitMessage(frame);
				};
				(async () => {
					let response;
					try {
						response = await originalFetch(hubUrl("/transport/stream"), {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/x-ndjson"
							},
							body: JSON.stringify({
								hostId,
								endpoint,
								args,
								connectionId
							}),
							signal: controller.signal
						});
					} catch (error) {
						if (inactive()) {
							finish();
							return;
						}
						sendFrame({
							type: "end",
							streamId
						});
						finish();
						return;
					}
					if (inactive()) {
						try {
							await response.body?.cancel();
						} catch {}
						finish();
						return;
					}
					if (!response.ok) {
						if (retryableStreamStatus(response.status)) {
							try {
								await response.body?.cancel();
							} catch {}
							if (!inactive()) sendFrame({
								type: "end",
								streamId
							});
							finish();
							return;
						}
						let data = null;
						try {
							data = await response.json();
						} catch {}
						if (inactive()) {
							finish();
							return;
						}
						const hubError = isRecord(data) && isRecord(data.error) ? data.error : null;
						sendFrame({
							type: "error",
							streamId,
							error: virtualizeRpcError(normalizeRpcError(hubError, "mhh/carrier", `HTTP ${response.status}`), hostId)
						});
						finish();
						return;
					}
					if (response.body === null) {
						sendFrame({
							type: "end",
							streamId
						});
						finish();
						return;
					}
					const reader = response.body.getReader();
					const decoder = new TextDecoder();
					let buffer = "";
					let terminal = false;
					let stop = false;
					const processLine = (line) => {
						const trimmed = line.trim();
						if (trimmed === "") return;
						let frame;
						try {
							frame = JSON.parse(trimmed);
						} catch {
							return;
						}
						if (!isRecord(frame) || typeof frame.type !== "string") return;
						if (frame.type === "item") {
							if (!("value" in frame)) return;
							const value = virtualizeStreamValue(frame.value, hostId, endpoint);
							if (value === void 0) return;
							sendFrame({
								type: "item",
								streamId,
								value
							});
						} else if (frame.type === "error") {
							terminal = true;
							stop = true;
							sendFrame({
								type: "error",
								streamId,
								error: virtualizeRpcError(normalizeRpcError(frame.error, "mhh/carrier", "remote stream failed"), hostId)
							});
						} else if (frame.type === "end") {
							terminal = true;
							stop = true;
							sendFrame({
								type: "end",
								streamId
							});
						}
					};
					try {
						while (!stop) {
							const chunk = await reader.read();
							if (chunk.done) break;
							if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
							let newline = buffer.indexOf("\n");
							while (newline !== -1) {
								const line = buffer.slice(0, newline);
								buffer = buffer.slice(newline + 1);
								processLine(line);
								if (stop) break;
								newline = buffer.indexOf("\n");
							}
							if (inactive()) break;
						}
						if (!stop && !inactive()) {
							buffer += decoder.decode();
							if (buffer.trim() !== "") processLine(buffer);
						}
					} catch (error) {
						if (!inactive() && !terminal) {
							terminal = true;
							sendFrame({
								type: "end",
								streamId
							});
						}
					} finally {
						try {
							await reader.cancel();
						} catch {}
					}
					if (terminal || stop) try {
						controller.abort();
					} catch {}
					else if (!inactive()) sendFrame({
						type: "end",
						streamId
					});
					finish();
				})();
			};
			const composedStreams = /* @__PURE__ */ new Map();
			const isComposedEndpoint = (endpoint) => endpoint === "session/control" || endpoint === "sessionStatus/follow" || endpoint === "workspace/follow" || endpoint === "session/searchStream" || endpoint === "officePreview/events" || endpoint === "sessionAutoResume/watch";
			const emptyWorkspaceSource = () => ({
				items: /* @__PURE__ */ new Map(),
				itemOrder: [],
				environments: /* @__PURE__ */ new Map(),
				archived: [],
				pinned: []
			});
			const workspaceSourceFromBaseline = (value) => {
				const source = emptyWorkspaceSource();
				if (!isRecord(value)) return source;
				const baseline = value;
				if (Array.isArray(baseline.items)) for (const item of baseline.items) {
					if (!isRecord(item)) continue;
					const workspace = item;
					if (typeof workspace.workspaceId !== "string") continue;
					source.items.set(workspace.workspaceId, workspace);
					if (!source.itemOrder.includes(workspace.workspaceId)) source.itemOrder.push(workspace.workspaceId);
				}
				if (Array.isArray(baseline.environments)) for (const environment of baseline.environments) {
					if (!isRecord(environment)) continue;
					const view = environment;
					if (typeof view.environmentId !== "string") continue;
					source.environments.set(view.environmentId, view);
				}
				if (Array.isArray(baseline.archivedSessionIds)) source.archived = baseline.archivedSessionIds.filter((id) => typeof id === "string");
				if (Array.isArray(baseline.pinnedSessionIds)) source.pinned = baseline.pinnedSessionIds.filter((id) => typeof id === "string");
				return source;
			};
			const copyWorkspaceSource = (target, source) => {
				target.items = source.items;
				target.itemOrder = source.itemOrder;
				target.environments = source.environments;
				target.archived = source.archived;
				target.pinned = source.pinned;
			};
			const workspaceSourceFor = (stream, key) => {
				if (key === "local") return stream.localWorkspace;
				return stream.hostWorkspace.get(key) ?? null;
			};
			const ensureHostWorkspaceSource = (stream, hostId) => {
				let source = stream.hostWorkspace.get(hostId);
				if (source === void 0) {
					source = emptyWorkspaceSource();
					stream.hostWorkspace.set(hostId, source);
				}
				if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
				return source;
			};
			const mergedWorkspaceBaselineValue = (stream) => {
				const items = [];
				const environments = [];
				const archived = [];
				const pinned = [];
				const seenItems = /* @__PURE__ */ new Set();
				const seenEnvironments = /* @__PURE__ */ new Set();
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.itemOrder) {
						const item = source.items.get(id);
						if (item === void 0 || seenItems.has(id)) continue;
						seenItems.add(id);
						items.push(item);
					}
					for (const [id, environment] of source.environments) {
						if (seenEnvironments.has(id)) continue;
						seenEnvironments.add(id);
						environments.push(environment);
					}
					for (const id of source.archived) if (!archived.includes(id)) archived.push(id);
					for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id);
				}
				return {
					items,
					environments,
					archivedSessionIds: archived,
					pinnedSessionIds: pinned
				};
			};
			const mergedWorkspaceOrder = (stream) => {
				const order = [];
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.itemOrder) if (!order.includes(id)) order.push(id);
				}
				return order;
			};
			const mergedArchived = (stream) => {
				const archived = [];
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.archived) if (!archived.includes(id)) archived.push(id);
				}
				return archived;
			};
			const mergedPinned = (stream) => {
				const pinned = [];
				for (const key of stream.workspaceSourceOrder) {
					const source = workspaceSourceFor(stream, key);
					if (source === null) continue;
					for (const id of source.pinned) if (!pinned.includes(id)) pinned.push(id);
				}
				return pinned;
			};
			const composedAutoResumeView = (stream) => {
				const local = stream.localAutoResume;
				const remote = [...stream.hostAutoResume.values()];
				const items = [];
				const earlierRuns = [];
				if (local !== null) {
					if (Array.isArray(local.items)) items.push(...local.items);
					if (Array.isArray(local.earlierRuns)) earlierRuns.push(...local.earlierRuns);
				}
				for (const view of remote) {
					if (Array.isArray(view.items)) items.push(...view.items);
					if (Array.isArray(view.earlierRuns)) earlierRuns.push(...view.earlierRuns);
				}
				const meta = local ?? remote[0] ?? null;
				earlierRuns.sort((left, right) => {
					return (isRecord(left) && typeof left.startedAt === "number" && Number.isFinite(left.startedAt) ? left.startedAt : Number.POSITIVE_INFINITY) - (isRecord(right) && typeof right.startedAt === "number" && Number.isFinite(right.startedAt) ? right.startedAt : Number.POSITIVE_INFINITY);
				});
				return {
					...meta ?? {},
					items,
					earlierRuns
				};
			};
			const applyWorkspaceIncrement = (source, frame) => {
				if (frame.type === "replace") {
					copyWorkspaceSource(source, workspaceSourceFromBaseline(frame.value));
					return;
				}
				if (frame.type === "upsert" && isRecord(frame.workspace) && typeof frame.workspace.workspaceId === "string") {
					const workspace = frame.workspace;
					const id = workspace.workspaceId;
					if (!source.items.has(id)) source.itemOrder.unshift(id);
					source.items.set(id, workspace);
					return;
				}
				if (frame.type === "remove" && typeof frame.workspaceId === "string") {
					source.items.delete(frame.workspaceId);
					source.itemOrder = source.itemOrder.filter((id) => id !== frame.workspaceId);
					return;
				}
				if (frame.type === "order" && Array.isArray(frame.workspaceIds)) {
					const order = [...frame.workspaceIds.filter((id) => typeof id === "string")];
					for (const id of source.items.keys()) if (!order.includes(id)) order.push(id);
					source.itemOrder = order;
					return;
				}
				if (frame.type === "archived" && Array.isArray(frame.archivedSessionIds)) {
					source.archived = frame.archivedSessionIds.filter((id) => typeof id === "string");
					return;
				}
				if (frame.type === "pinned" && Array.isArray(frame.pinnedSessionIds)) {
					source.pinned = frame.pinnedSessionIds.filter((id) => typeof id === "string");
					return;
				}
				if (frame.type === "environment" && isRecord(frame.environment) && typeof frame.environment.environmentId === "string") {
					source.environments.set(frame.environment.environmentId, frame.environment);
					return;
				}
				if (frame.type === "environmentRemoved" && typeof frame.environmentId === "string") source.environments.delete(frame.environmentId);
			};
			const clearComposedBaselineTimer = (stream) => {
				if (stream.baselineTimer === null) return;
				clearTimeout(stream.baselineTimer);
				stream.baselineTimer = null;
			};
			const emitComposedItem = (stream, value) => {
				if (stream.stopped || socketClosed) return;
				emitMessage({
					type: "item",
					streamId: stream.streamId,
					value
				});
			};
			const emitComposedEnd = (stream) => {
				if (stream.stopped || socketClosed) return;
				emitMessage({
					type: "end",
					streamId: stream.streamId
				});
			};
			const queueComposedValue = (stream, value) => {
				if (stream.stopped) return;
				if (stream.baselineFlushed) emitComposedItem(stream, value);
				else if (stream.pending.length < MAX_COMPOSED_PENDING) stream.pending.push(value);
			};
			const emitWorkspaceReplace = (stream) => {
				emitComposedItem(stream, {
					type: "replace",
					value: mergedWorkspaceBaselineValue(stream)
				});
			};
			const emitControlBaselineProjections = (stream, projections) => {
				for (const [sessionId, rawBaseline] of Object.entries(projections)) {
					if (!isRecord(rawBaseline)) continue;
					const values = isRecord(rawBaseline.values) ? rawBaseline.values : {};
					const changes = Object.entries(values).map(([key, val]) => ({
						key,
						val
					}));
					emitComposedItem(stream, {
						type: "projection",
						sessionId,
						seq: typeof rawBaseline.asOfSeq === "number" ? rawBaseline.asOfSeq : 0,
						changes
					});
				}
			};
			const composedBaselineFrame = (stream) => {
				if (stream.endpoint === "session/control") {
					if (stream.localControlBaseline === null && stream.hostControlBaselines.size === 0) return null;
					const projections = {};
					if (stream.localControlBaseline !== null && isRecord(stream.localControlBaseline.projections)) Object.assign(projections, stream.localControlBaseline.projections);
					for (const baseline of stream.hostControlBaselines.values()) if (isRecord(baseline.projections)) Object.assign(projections, baseline.projections);
					return {
						type: "baseline",
						value: {
							...stream.localControlExtra,
							projections
						}
					};
				}
				if (stream.endpoint === "sessionStatus/follow") {
					if (stream.localStatusItems === null && stream.hostStatusItems.size === 0) return null;
					const items = [];
					if (stream.localStatusItems !== null) items.push(...stream.localStatusItems);
					for (const hostItems of stream.hostStatusItems.values()) items.push(...hostItems);
					return {
						type: "baseline",
						items
					};
				}
				if (stream.endpoint === "officePreview/events" || stream.endpoint === "session/searchStream" || stream.endpoint === "sessionAutoResume/watch") return null;
				if (stream.localWorkspace === null && stream.hostWorkspace.size === 0) return null;
				return {
					type: "baseline",
					value: mergedWorkspaceBaselineValue(stream)
				};
			};
			const flushComposedBaseline = (stream) => {
				if (stream.stopped || stream.baselineFlushed) return;
				const frame = composedBaselineFrame(stream);
				if (frame === null) return;
				stream.baselineFlushed = true;
				clearComposedBaselineTimer(stream);
				emitComposedItem(stream, frame);
				const pending = stream.pending;
				stream.pending = [];
				for (const value of pending) emitComposedItem(stream, value);
			};
			const maybeFlushComposedBaseline = (stream) => {
				if (stream.stopped || stream.baselineFlushed) return;
				if (!stream.baselineFlushRequested) {
					if (!stream.hostsKnown || !stream.localBaselineSettled) return;
					for (const host of stream.hosts.values()) if (!host.baselineSettled) return;
				}
				flushComposedBaseline(stream);
			};
			const stopComposedHostConnection = (host) => {
				host.token += 1;
				if (host.retryTimer !== null) {
					clearTimeout(host.retryTimer);
					host.retryTimer = null;
				}
				const controller = host.controller;
				host.controller = null;
				host.connectionId = null;
				if (controller === null) return;
				try {
					controller.abort();
				} catch {}
			};
			const removeComposedHost = (stream, hostId) => {
				const host = stream.hosts.get(hostId);
				if (host !== void 0) {
					host.stopped = true;
					stopComposedHostConnection(host);
					stream.hosts.delete(hostId);
				}
				if (stream.endpoint === "session/control") {
					stream.hostControlBaselines.delete(hostId);
					return;
				}
				if (stream.endpoint === "sessionStatus/follow") {
					stream.hostStatusItems.delete(hostId);
					return;
				}
				if (stream.endpoint === "session/searchStream") {
					stream.remoteSearchDone.delete(hostId);
					return;
				}
				if (stream.endpoint === "sessionAutoResume/watch") {
					stream.hostAutoResume.delete(hostId);
					if (stream.baselineFlushed) emitComposedItem(stream, composedAutoResumeView(stream));
					return;
				}
				if (stream.endpoint === "officePreview/events") return;
				const source = stream.hostWorkspace.get(hostId);
				stream.hostWorkspace.delete(hostId);
				stream.workspaceSourceOrder = stream.workspaceSourceOrder.filter((key) => key !== hostId);
				clearOwnerHostWorkspacePaths(stream, hostId);
				if (source === void 0 || !stream.baselineFlushed) return;
				emitWorkspaceReplace(stream);
			};
			const convertControlBaseline = (value, hostId) => {
				if (!isRecord(value) || value.type !== "baseline" || !isRecord(value.value)) return null;
				const rawProjections = isRecord(value.value.projections) ? value.value.projections : {};
				const projections = {};
				for (const [sessionId, baseline] of Object.entries(rawProjections)) projections[toVirtualId(hostId, sessionId)] = virtualizeProjectionBaseline(baseline, hostId);
				return {
					...value.value,
					projections
				};
			};
			const convertControlProjection = (value, hostId) => {
				if (!isRecord(value) || value.type !== "projection") return null;
				const sessionId = typeof value.sessionId === "string" ? toVirtualId(hostId, value.sessionId) : value.sessionId;
				const changes = Array.isArray(value.changes) ? value.changes.map((change) => {
					if (!isRecord(change)) return change;
					if (change.key === "subagentCatalog" && Array.isArray(change.val)) return {
						...change,
						val: change.val.map((entry) => {
							if (!isRecord(entry) || typeof entry.id !== "string") return entry;
							return {
								...entry,
								id: toVirtualId(hostId, entry.id)
							};
						})
					};
					return change;
				}) : value.changes;
				return {
					...value,
					sessionId,
					changes
				};
			};
			const convertStatusBaseline = (value, hostId) => {
				if (!isRecord(value) || value.type !== "baseline" || !Array.isArray(value.items)) return null;
				return value.items.map((item) => virtualizeStructured(item, hostId));
			};
			const convertStatusChanged = (value, hostId) => {
				if (!isRecord(value) || value.type !== "changed") return null;
				return {
					...value,
					state: virtualizeStructured(value.state, hostId)
				};
			};
			const convertWorkspaceBaseline = (value, hostId) => {
				if (!isRecord(value) || value.type !== "baseline" || !isRecord(value.value)) return null;
				return virtualizeStructured(value.value, hostId);
			};
			const remoteWorkspaceIncrementFrame = (stream, hostId, converted) => {
				const source = ensureHostWorkspaceSource(stream, hostId);
				applyWorkspaceIncrement(source, converted);
				if (converted.type === "replace") {
					const value = isRecord(converted.value) ? converted.value : {};
					replaceOwnerHostWorkspacePaths(stream, hostId, Array.isArray(value.items) ? value.items : [], Array.isArray(value.environments) ? value.environments : []);
					return {
						type: "replace",
						value: mergedWorkspaceBaselineValue(stream)
					};
				}
				if (converted.type === "upsert") {
					upsertOwnerHostWorkspacePath(stream, hostId, converted.workspace);
					return {
						type: "upsert",
						workspace: converted.workspace
					};
				}
				if (converted.type === "remove") {
					removeOwnerHostWorkspacePathById(stream, hostId, converted.workspaceId);
					return {
						type: "remove",
						workspaceId: converted.workspaceId
					};
				}
				if (converted.type === "order") return {
					type: "order",
					workspaceIds: mergedWorkspaceOrder(stream)
				};
				if (converted.type === "archived") return {
					type: "archived",
					archivedSessionIds: mergedArchived(stream)
				};
				if (converted.type === "pinned") return {
					type: "pinned",
					pinnedSessionIds: mergedPinned(stream)
				};
				if (converted.type === "environment") {
					upsertOwnerHostEnvironmentPath(stream, hostId, converted.environment);
					return {
						type: "environment",
						environment: converted.environment
					};
				}
				if (converted.type === "environmentRemoved") {
					removeOwnerHostEnvironmentPath(stream, hostId, converted.environmentId);
					return {
						type: "environmentRemoved",
						environmentId: converted.environmentId
					};
				}
				return converted;
			};
			const buildSearchArgs = (args, hostId) => {
				const request = isRecord(args.request) ? args.request : null;
				if (request === null || !Array.isArray(request.seen)) return args;
				const seen = [];
				for (const id of request.seen) {
					if (typeof id !== "string") continue;
					const parsed = parseVirtualSessionId(id);
					if (parsed === null || parsed.hostId !== hostId) continue;
					seen.push(parsed.sessionId);
				}
				return {
					...args,
					request: {
						...request,
						seen
					}
				};
			};
			const searchDoneInfo = (value) => {
				if (!isRecord(value)) return {
					hasMore: false,
					available: false,
					complete: false
				};
				return {
					hasMore: value.hasMore === true,
					available: value.available === true,
					complete: value.complete !== false,
					...value.progress !== void 0 ? { progress: value.progress } : {}
				};
			};
			const maybeFinishSearch = (stream) => {
				if (stream.stopped || stream.searchDoneEmitted || !stream.hostsKnown) return;
				if (stream.localSearchDone === null && !stream.localSearchEnded) return;
				for (const hostId of stream.hosts.keys()) if (!stream.remoteSearchDone.has(hostId)) return;
				const sources = [];
				if (stream.localSearchDone !== null) sources.push({
					info: stream.localSearchDone,
					local: true
				});
				else if (stream.localSearchEnded) sources.push({
					info: {
						hasMore: false,
						available: true,
						complete: true
					},
					local: true
				});
				for (const done of stream.remoteSearchDone.values()) sources.push({
					info: done,
					local: false
				});
				const hasMore = sources.some((source) => source.info.hasMore);
				const available = sources.some((source) => source.info.available);
				const complete = sources.every((source) => !source.info.available || source.info.complete);
				const localProgress = sources.find((source) => source.local && source.info.available && source.info.progress !== void 0);
				const anyProgress = sources.find((source) => source.info.available && source.info.progress !== void 0);
				const progress = localProgress?.info.progress ?? anyProgress?.info.progress;
				stream.searchDoneEmitted = true;
				const done = {
					type: "done",
					hasMore,
					available,
					complete
				};
				if (progress !== void 0) done.progress = progress;
				emitComposedItem(stream, done);
				emitComposedEnd(stream);
				for (const host of stream.hosts.values()) stopComposedHostConnection(host);
				if (stream.localSearchEnded) composedStreams.delete(stream.streamId);
			};
			const processRemoteComposedValue = (stream, host, value) => {
				if (stream.stopped || socketClosed || host.stopped) return;
				if (stream.endpoint === "session/searchStream" && stream.searchDoneEmitted) return;
				const hostId = host.hostId;
				if (stream.endpoint === "session/control") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const converted = convertControlBaseline(frame, hostId);
						if (converted === null) return;
						stream.hostControlBaselines.set(hostId, converted);
						host.baselineSettled = true;
						host.retryDelayMs = eventsRetryMs;
						if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
						else if (isRecord(converted.projections)) emitControlBaselineProjections(stream, converted.projections);
						return;
					}
					if (frame.type === "projection") {
						const converted = convertControlProjection(frame, hostId);
						if (converted !== null) queueComposedValue(stream, converted);
					}
					return;
				}
				if (stream.endpoint === "sessionStatus/follow") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const items = convertStatusBaseline(frame, hostId);
						if (items === null) return;
						stream.hostStatusItems.set(hostId, items);
						host.baselineSettled = true;
						host.retryDelayMs = eventsRetryMs;
						if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
						else for (const item of items) emitComposedItem(stream, {
							type: "changed",
							state: item
						});
						return;
					}
					if (frame.type === "changed") {
						const converted = convertStatusChanged(frame, hostId);
						if (converted !== null) queueComposedValue(stream, converted);
					}
					return;
				}
				if (stream.endpoint === "workspace/follow") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const converted = convertWorkspaceBaseline(frame, hostId);
						if (converted === null) return;
						const source = workspaceSourceFromBaseline(converted);
						stream.hostWorkspace.set(hostId, source);
						if (!stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
						replaceOwnerHostWorkspacePaths(stream, hostId, Array.isArray(converted.items) ? converted.items : [], Array.isArray(converted.environments) ? converted.environments : []);
						host.baselineSettled = true;
						host.retryDelayMs = eventsRetryMs;
						if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
						else emitWorkspaceReplace(stream);
						return;
					}
					const converted = virtualizeStructured(frame, hostId);
					if (!isRecord(converted)) return;
					const increment = remoteWorkspaceIncrementFrame(stream, hostId, converted);
					queueComposedValue(stream, increment);
					return;
				}
				if (stream.endpoint === "officePreview/events") {
					if (!isRecord(value)) return;
					emitComposedItem(stream, virtualizeStructured(value, hostId));
					return;
				}
				if (stream.endpoint === "sessionAutoResume/watch") {
					if (!isRecord(value)) return;
					const view = value;
					stream.hostAutoResume.set(hostId, virtualizeStructured(view, hostId));
					host.baselineSettled = true;
					host.retryDelayMs = eventsRetryMs;
					if (!stream.baselineFlushed) maybeFlushComposedBaseline(stream);
					else emitComposedItem(stream, composedAutoResumeView(stream));
					return;
				}
				if (!isRecord(value)) return;
				const frame = value;
				if (stream.remoteSearchDone.has(hostId)) return;
				if (frame.type === "matches") {
					const items = Array.isArray(frame.items) ? frame.items.map((item) => virtualizeStructured(item, hostId)) : [];
					emitComposedItem(stream, {
						type: "matches",
						items
					});
					return;
				}
				if (frame.type === "done") {
					stream.remoteSearchDone.set(hostId, searchDoneInfo(frame));
					maybeFinishSearch(stream);
				}
			};
			const processLocalComposedValue = (stream, value) => {
				if (stream.stopped || socketClosed) return;
				if (stream.endpoint === "session/searchStream" && (stream.searchDoneEmitted || stream.localSearchDone !== null)) return;
				if (stream.endpoint === "session/control") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const controlValue = isRecord(frame.value) ? frame.value : {};
						if (stream.baselineFlushed) {
							const projections = isRecord(controlValue.projections) ? controlValue.projections : {};
							emitControlBaselineProjections(stream, projections);
							return;
						}
						const baselineValue = controlValue;
						const projections = isRecord(baselineValue.projections) ? baselineValue.projections : {};
						const extra = {};
						for (const [key, entry] of Object.entries(baselineValue)) if (key !== "projections") extra[key] = entry;
						stream.localControlExtra = extra;
						stream.localControlBaseline = { projections };
						stream.localBaselineSettled = true;
						maybeFlushComposedBaseline(stream);
						return;
					}
					queueComposedValue(stream, frame);
					return;
				}
				if (stream.endpoint === "sessionStatus/follow") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const items = Array.isArray(frame.items) ? frame.items : [];
						if (stream.baselineFlushed) {
							for (const item of items) emitComposedItem(stream, {
								type: "changed",
								state: item
							});
							return;
						}
						stream.localStatusItems = items;
						stream.localBaselineSettled = true;
						maybeFlushComposedBaseline(stream);
						return;
					}
					queueComposedValue(stream, frame);
					return;
				}
				if (stream.endpoint === "workspace/follow") {
					if (!isRecord(value)) return;
					const frame = value;
					if (frame.type === "baseline") {
						const source = workspaceSourceFromBaseline(frame.value);
						stream.localWorkspace = source;
						setLocalWorkspacePathsFromSource(stream, source);
						if (!stream.workspaceSourceOrder.includes("local")) stream.workspaceSourceOrder.unshift("local");
						if (stream.baselineFlushed) {
							emitWorkspaceReplace(stream);
							return;
						}
						stream.localBaselineSettled = true;
						maybeFlushComposedBaseline(stream);
						return;
					}
					if (stream.localWorkspace !== null) {
						applyWorkspaceIncrement(stream.localWorkspace, frame);
						setLocalWorkspacePathsFromSource(stream, stream.localWorkspace);
					}
					queueComposedValue(stream, frame);
					return;
				}
				if (stream.endpoint === "officePreview/events") {
					emitComposedItem(stream, value);
					return;
				}
				if (stream.endpoint === "sessionAutoResume/watch") {
					if (!isRecord(value)) return;
					stream.localAutoResume = value;
					if (!stream.baselineFlushed) {
						stream.localBaselineSettled = true;
						maybeFlushComposedBaseline(stream);
					} else emitComposedItem(stream, composedAutoResumeView(stream));
					return;
				}
				if (!isRecord(value)) return;
				const frame = value;
				if (frame.type === "matches") {
					emitComposedItem(stream, frame);
					return;
				}
				if (frame.type === "done") {
					stream.localSearchDone = searchDoneInfo(frame);
					maybeFinishSearch(stream);
				}
			};
			const stopComposedStream = (stream) => {
				if (stream.stopped) return;
				stream.stopped = true;
				clearComposedBaselineTimer(stream);
				if (stream.refreshTimer !== null) {
					clearInterval(stream.refreshTimer);
					stream.refreshTimer = null;
				}
				stream.refreshGeneration += 1;
				const refreshController = stream.refreshController;
				stream.refreshController = null;
				if (refreshController !== null) try {
					refreshController.abort();
				} catch {}
				for (const host of stream.hosts.values()) {
					host.stopped = true;
					stopComposedHostConnection(host);
				}
				stream.hosts.clear();
				stream.pending = [];
				releaseOwnerWorkspacePaths(stream);
				composedStreams.delete(stream.streamId);
				uplinkChains.delete(stream.streamId);
			};
			const scheduleComposedHostReconnect = (stream, host) => {
				if (host.stopped || stream.stopped || socketClosed) return;
				if (stream.endpoint === "session/searchStream") return;
				if (host.retryTimer !== null) return;
				const delay = host.retryDelayMs;
				host.retryDelayMs = Math.min(eventsRetryMaxMs, host.retryDelayMs * 2);
				host.retryTimer = setTimeout(() => {
					host.retryTimer = null;
					if (host.stopped || stream.stopped || socketClosed) return;
					if (stream.hosts.get(host.hostId) !== host) return;
					connectComposedHost(stream, host);
				}, delay);
			};
			const finishComposedHostConnection = (stream, host, reconnect) => {
				if (host.stopped || stream.stopped || socketClosed) return;
				host.baselineSettled = true;
				if (stream.endpoint === "session/searchStream") {
					if (!stream.remoteSearchDone.has(host.hostId)) stream.remoteSearchDone.set(host.hostId, {
						hasMore: false,
						available: false,
						complete: true
					});
					maybeFinishSearch(stream);
					return;
				}
				maybeFlushComposedBaseline(stream);
				if (reconnect) scheduleComposedHostReconnect(stream, host);
			};
			const connectComposedHost = (stream, host) => {
				if (host.stopped || stream.stopped || socketClosed) return;
				const previous = host.controller;
				if (previous !== null) try {
					previous.abort();
				} catch {}
				const token = ++host.token;
				const controller = new AbortController();
				const connectionId = randomStreamConnectionId();
				host.controller = controller;
				host.connectionId = connectionId;
				const hostId = host.hostId;
				const args = stream.endpoint === "session/searchStream" ? buildSearchArgs(stream.args, hostId) : stream.args;
				const inactive = () => host.stopped || stream.stopped || socketClosed || host.token !== token || host.controller !== controller;
				(async () => {
					let response;
					try {
						response = await originalFetch(hubUrl("/transport/stream"), {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/x-ndjson"
							},
							body: JSON.stringify({
								hostId,
								endpoint: stream.endpoint,
								args,
								connectionId
							}),
							signal: controller.signal
						});
					} catch {
						if (!inactive()) {
							if (host.controller === controller) {
								host.controller = null;
								if (host.connectionId === connectionId) host.connectionId = null;
							}
							finishComposedHostConnection(stream, host, true);
						}
						return;
					}
					if (inactive()) {
						try {
							await response.body?.cancel();
						} catch {}
						return;
					}
					if (!response.ok || response.body === null) {
						try {
							await response.body?.cancel();
						} catch {}
						const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token);
						if (host.controller === controller) {
							host.controller = null;
							if (host.connectionId === connectionId) host.connectionId = null;
						}
						if (stillActive) finishComposedHostConnection(stream, host, true);
						return;
					}
					host.retryDelayMs = eventsRetryMs;
					const reader = response.body.getReader();
					const decoder = new TextDecoder();
					let buffer = "";
					let stop = false;
					let settled = false;
					const settle = (reconnect) => {
						if (settled) return;
						settled = true;
						const stillActive = !(host.stopped || stream.stopped || socketClosed || host.token !== token);
						if (host.controller === controller) {
							host.controller = null;
							if (host.connectionId === connectionId) host.connectionId = null;
						}
						if (stillActive) finishComposedHostConnection(stream, host, reconnect);
					};
					const processLine = (line) => {
						const trimmed = line.trim();
						if (trimmed === "") return;
						let frame;
						try {
							frame = JSON.parse(trimmed);
						} catch {
							return;
						}
						if (!isRecord(frame) || typeof frame.type !== "string") return;
						if (frame.type === "item") {
							if (!("value" in frame)) return;
							processRemoteComposedValue(stream, host, frame.value);
						} else if (frame.type === "error") {
							stop = true;
							settle(true);
						} else if (frame.type === "end") {
							stop = true;
							settle(true);
						}
					};
					try {
						while (!stop) {
							const chunk = await reader.read();
							if (chunk.done) break;
							if (chunk.value !== void 0) buffer += decoder.decode(chunk.value, { stream: true });
							let newline = buffer.indexOf("\n");
							while (newline !== -1) {
								const line = buffer.slice(0, newline);
								buffer = buffer.slice(newline + 1);
								processLine(line);
								if (stop) break;
								newline = buffer.indexOf("\n");
							}
							if (inactive()) break;
						}
						if (!stop && !inactive()) {
							buffer += decoder.decode();
							if (buffer.trim() !== "") processLine(buffer);
						}
					} catch {} finally {
						try {
							await reader.cancel();
						} catch {}
					}
					if (!settled && !inactive()) settle(true);
				})();
			};
			const reconcileComposedHosts = (stream, hostIds) => {
				if (stream.stopped || socketClosed) return;
				const desired = new Set(hostIds);
				for (const hostId of [...stream.hosts.keys()]) {
					if (desired.has(hostId)) continue;
					removeComposedHost(stream, hostId);
				}
				for (const hostId of hostIds) {
					if (stream.hosts.has(hostId)) continue;
					const host = {
						hostId,
						controller: null,
						connectionId: null,
						retryTimer: null,
						retryDelayMs: eventsRetryMs,
						stopped: false,
						baselineSettled: false,
						token: 0
					};
					stream.hosts.set(hostId, host);
					if (stream.endpoint === "workspace/follow" && !stream.workspaceSourceOrder.includes(hostId)) stream.workspaceSourceOrder.push(hostId);
					connectComposedHost(stream, host);
				}
				stream.hostsKnown = true;
				maybeFlushComposedBaseline(stream);
				maybeFinishSearch(stream);
			};
			const parseComposedHostIds = (data) => {
				if (!isRecord(data) || !Array.isArray(data.hosts)) return null;
				const ids = [];
				const seen = /* @__PURE__ */ new Set();
				for (const host of data.hosts) {
					if (!isRecord(host) || typeof host.id !== "string" || host.id === "") continue;
					if (seen.has(host.id)) continue;
					seen.add(host.id);
					ids.push(host.id);
				}
				return ids;
			};
			const refreshComposedHosts = (stream) => {
				if (stream.stopped || socketClosed || stream.refreshPending) return;
				stream.refreshPending = true;
				const generation = stream.refreshGeneration;
				const controller = new AbortController();
				stream.refreshController = controller;
				const signal = combineSignalWithTimeout(controller.signal, eventsHostsTimeoutMs);
				(async () => {
					let hostIds = null;
					try {
						const init = {
							method: "GET",
							headers: { accept: "application/json" },
							cache: "no-store"
						};
						if (signal !== void 0) init.signal = signal;
						const response = await originalFetch(hubUrl("/hosts"), init);
						if (response.ok) {
							const data = await response.json();
							hostIds = parseComposedHostIds(data);
						}
					} catch {} finally {
						if (stream.refreshController === controller) stream.refreshController = null;
						if (generation === stream.refreshGeneration) stream.refreshPending = false;
					}
					if (stream.stopped || socketClosed || generation !== stream.refreshGeneration) return;
					if (hostIds !== null) reconcileComposedHosts(stream, hostIds);
					else if (stream.endpoint === "session/searchStream") {
						stream.hostsKnown = true;
						maybeFinishSearch(stream);
					} else maybeFlushComposedBaseline(stream);
				})();
			};
			const openComposedStream = (streamId, endpoint, args) => {
				const existing = composedStreams.get(streamId);
				if (existing !== void 0) stopComposedStream(existing);
				const stream = {
					streamId,
					endpoint,
					args,
					stopped: false,
					hostsKnown: false,
					hosts: /* @__PURE__ */ new Map(),
					refreshTimer: null,
					refreshController: null,
					refreshPending: false,
					refreshGeneration: 0,
					baselineTimer: null,
					baselineFlushed: endpoint === "session/searchStream" || endpoint === "officePreview/events" || endpoint === "sessionAutoResume/watch",
					baselineFlushRequested: false,
					localBaselineSettled: false,
					pending: [],
					localControlBaseline: null,
					localControlExtra: {},
					hostControlBaselines: /* @__PURE__ */ new Map(),
					localStatusItems: null,
					hostStatusItems: /* @__PURE__ */ new Map(),
					localWorkspace: null,
					hostWorkspace: /* @__PURE__ */ new Map(),
					workspaceSourceOrder: [],
					localSearchDone: null,
					localSearchEnded: false,
					remoteSearchDone: /* @__PURE__ */ new Map(),
					searchDoneEmitted: false,
					localAutoResume: null,
					hostAutoResume: /* @__PURE__ */ new Map()
				};
				composedStreams.set(streamId, stream);
				if (endpoint === "session/searchStream") {
					refreshComposedHosts(stream);
					return;
				}
				if (endpoint !== "officePreview/events" && endpoint !== "sessionAutoResume/watch") stream.baselineTimer = setTimeout(() => {
					stream.baselineTimer = null;
					if (stream.stopped || stream.baselineFlushed) return;
					stream.baselineFlushRequested = true;
					maybeFlushComposedBaseline(stream);
					if (!stream.baselineFlushed) stream.pending = [];
				}, baselineTimeoutMs);
				refreshComposedHosts(stream);
				if (eventsRefreshMs > 0) stream.refreshTimer = setInterval(() => refreshComposedHosts(stream), eventsRefreshMs);
			};
			const handleComposedLocalFrame = (stream, frame, rawData) => {
				if (stream.stopped) return;
				if (frame.type === "item") {
					processLocalComposedValue(stream, frame.value);
					return;
				}
				if (frame.type === "error") {
					if (stream.endpoint === "session/searchStream") {
						emitMessage(frame);
						stopComposedStream(stream);
						return;
					}
					stopComposedStream(stream);
					emitMessage(frame);
					return;
				}
				if (frame.type === "end") {
					if (stream.endpoint === "session/searchStream") {
						stream.localSearchEnded = true;
						if (stream.localSearchDone === null) stream.localSearchDone = {
							hasMore: false,
							available: true,
							complete: true
						};
						maybeFinishSearch(stream);
						if (stream.searchDoneEmitted && stream.localSearchEnded) composedStreams.delete(stream.streamId);
						return;
					}
					stopComposedStream(stream);
					emitMessage(frame);
					return;
				}
				if (typeof rawData === "string") dispatch("message", { data: rawData });
			};
			const abortComposedStreams = () => {
				for (const stream of [...composedStreams.values()]) stopComposedStream(stream);
			};
			const queueRemoteUplink = (streamId, target, message) => {
				const path = message.type === "end" ? "/transport/stream/end" : "/transport/stream/item";
				const body = message.type === "end" ? {
					hostId: target.hostId,
					connectionId: target.connectionId
				} : {
					hostId: target.hostId,
					connectionId: target.connectionId,
					value: message.value
				};
				const next = (uplinkChains.get(streamId) ?? Promise.resolve()).catch(() => {}).then(async () => {
					if (socketClosed || !target.active()) return;
					try {
						const response = await originalFetch(hubUrl(path), {
							method: "POST",
							headers: {
								"content-type": "application/json",
								accept: "application/json"
							},
							body: JSON.stringify(body)
						});
						try {
							await response.body?.cancel();
						} catch {}
					} catch {}
				});
				uplinkChains.set(streamId, next);
				next.finally(() => {
					if (uplinkChains.get(streamId) === next) uplinkChains.delete(streamId);
				});
			};
			const send = (data) => {
				if (typeof data !== "string") {
					real.send(data);
					return;
				}
				let message;
				try {
					message = JSON.parse(data);
				} catch {
					real.send(data);
					return;
				}
				if (!isRecord(message) || typeof message.type !== "string") {
					real.send(data);
					return;
				}
				if (message.type === "cancel") {
					if (typeof message.streamId === "string" && message.streamId === eventsStreamId) {
						abortRemoteEvents();
						clearEventState();
						real.send(data);
						return;
					}
					if (typeof message.streamId === "string") {
						const composed = composedStreams.get(message.streamId);
						if (composed !== void 0) {
							stopComposedStream(composed);
							real.send(data);
							return;
						}
					}
					if (typeof message.streamId === "string") {
						const entry = remoteStreams.get(message.streamId);
						if (entry !== void 0) {
							entry.cancelled = true;
							uplinkChains.delete(message.streamId);
							remoteStreams.delete(message.streamId);
							remoteStreamIds.delete(message.streamId);
							try {
								entry.controller.abort();
							} catch {}
							return;
						}
						if (remoteStreamIds.has(message.streamId)) return;
					}
					real.send(data);
					return;
				}
				if (message.type === "open" && message.endpoint === "$events") {
					const streamId = message.streamId;
					const payload = message.payload;
					if (typeof streamId !== "string" || streamId === "" || !isRecord(payload) || !isRecord(payload.args)) {
						real.send(data);
						return;
					}
					if (eventsStreamId !== null && eventsStreamId !== streamId) try {
						real.send(JSON.stringify({
							type: "cancel",
							streamId: eventsStreamId
						}));
					} catch {}
					abortRemoteEvents();
					clearEventState();
					eventsStreamId = streamId;
					localEventsReady = false;
					pendingEventFrames = [];
					remoteStreamIds.add(streamId);
					real.send(data);
					startRemoteEvents(streamId);
					return;
				}
				if (message.type === "open" && isComposedEndpoint(message.endpoint)) {
					const streamId = message.streamId;
					const payload = message.payload;
					const args = isRecord(payload) && isRecord(payload.args) ? payload.args : {};
					if (typeof streamId !== "string" || streamId === "") {
						real.send(data);
						return;
					}
					openComposedStream(streamId, message.endpoint, args);
					real.send(data);
					return;
				}
				if (message.type === "open") {
					const streamId = message.streamId;
					const endpoint = message.endpoint;
					const payload = message.payload;
					const args = isRecord(payload) && isRecord(payload.args) ? payload.args : null;
					if (typeof streamId !== "string" || streamId === "" || typeof endpoint !== "string" || args === null) {
						real.send(data);
						return;
					}
					const refs = [];
					collectVirtualRefs(args, refs);
					if (refs.length === 0) {
						real.send(data);
						return;
					}
					const hostIds = new Set(refs.map((ref) => ref.hostId));
					if (hostIds.size > 1) {
						emitMessage({
							type: "error",
							streamId,
							error: {
								code: "mhh/mixed-hosts",
								message: "virtual session ids from multiple hosts",
								details: {}
							}
						});
						return;
					}
					remoteStreamIds.add(streamId);
					const hostId = [...hostIds][0];
					const existing = remoteStreams.get(streamId);
					if (existing !== void 0) {
						existing.cancelled = true;
						try {
							existing.controller.abort();
						} catch {}
						remoteStreams.delete(streamId);
					}
					startRemoteStream(streamId, hostId, endpoint, rewriteVirtualToRaw(args, hostId));
					return;
				}
				if ((message.type === "item" || message.type === "end") && typeof message.streamId === "string") {
					if (eventsStreamId !== null && message.streamId === eventsStreamId) {
						real.send(data);
						return;
					}
					if (message.type === "item" && !("value" in message)) return;
					const entry = remoteStreams.get(message.streamId);
					if (entry !== void 0) {
						queueRemoteUplink(message.streamId, {
							hostId: entry.hostId,
							connectionId: entry.connectionId,
							active: () => {
								return remoteStreams.get(message.streamId) === entry && !entry.cancelled && !entry.closed && !socketClosed;
							}
						}, message);
						return;
					}
					const composed = composedStreams.get(message.streamId);
					if (composed !== void 0) {
						if (composed.stopped) return;
						for (const host of composed.hosts.values()) {
							const connectionId = host.connectionId;
							if (host.stopped || host.controller === null || connectionId === null) continue;
							queueRemoteUplink(message.streamId, {
								hostId: host.hostId,
								connectionId,
								active: () => {
									const current = composedStreams.get(message.streamId);
									if (current !== composed || current.stopped || socketClosed) return false;
									return current.hosts.get(host.hostId) === host && !host.stopped && host.controller !== null && host.connectionId === connectionId;
								}
							}, message);
						}
						return;
					}
					if (remoteStreamIds.has(message.streamId)) return;
				}
				real.send(data);
			};
			const handleRealMessage = (event) => {
				const data = event?.data;
				let handled = false;
				if (typeof data === "string" && composedStreams.size > 0) try {
					const parsed = JSON.parse(data);
					if (isRecord(parsed) && typeof parsed.streamId === "string") {
						const frame = parsed;
						const stream = composedStreams.get(frame.streamId);
						if (stream !== void 0) {
							handleComposedLocalFrame(stream, parsed, data);
							handled = true;
						}
					}
				} catch {}
				let localReady = false;
				if (typeof data === "string" && eventsStreamId !== null) try {
					const parsed = JSON.parse(data);
					const frame = parsed;
					if (isRecord(parsed) && frame.type === "item" && frame.streamId === eventsStreamId && isRecord(frame.value) && frame.value.type === REMOTE_EVENT_STREAM_READY.type) localReady = true;
				} catch {}
				if (!handled) dispatch("message", { data });
				if (localReady && !localEventsReady && eventsStreamId !== null) {
					localEventsReady = true;
					flushEventFrames();
				}
			};
			if (typeof real.addEventListener === "function") {
				real.addEventListener("open", (event) => dispatch("open", event ?? {}));
				real.addEventListener("message", handleRealMessage);
				real.addEventListener("error", (event) => dispatch("error", event ?? {}));
				real.addEventListener("close", (event) => {
					socketClosed = true;
					abortRemoteStreams();
					abortComposedStreams();
					abortRemoteEvents();
					clearEventState();
					dispatch("close", event ?? {});
				});
			} else {
				real.onopen = (event) => dispatch("open", event ?? {});
				real.onmessage = handleRealMessage;
				real.onerror = (event) => dispatch("error", event ?? {});
				real.onclose = (event) => {
					socketClosed = true;
					abortRemoteStreams();
					abortComposedStreams();
					abortRemoteEvents();
					clearEventState();
					dispatch("close", event ?? {});
				};
			}
			return {
				get readyState() {
					return real.readyState;
				},
				send,
				close(code, reason) {
					socketClosed = true;
					abortRemoteStreams();
					abortComposedStreams();
					abortRemoteEvents();
					clearEventState();
					try {
						if (code === void 0) real.close();
						else real.close(code, reason);
					} catch {}
				},
				addEventListener(type, handler, options) {
					if (type in listeners) addListener(type, handler, options);
				},
				removeEventListener(type, handler) {
					if (type in listeners) removeListener(type, handler);
				}
			};
		};
		const createWebSocket = (url) => {
			let parsed = null;
			try {
				parsed = new URL(url, currentBaseURI());
			} catch {
				parsed = null;
			}
			if (!(parsed !== null && (parsed.pathname === "/api/remote.mux" || parsed.pathname.endsWith("/api/remote.mux"))) || typeof WebSocketImpl !== "function") return new WebSocketImpl(url);
			return createMuxSocket(url);
		};
		return {
			fetch,
			createWebSocket,
			uploadFetch
		};
	}
	/** Install the router into `__DSH_TRANSPORT__` unless a transport already exists. */
	function installTransport(options = {}) {
		const globals = globalThis;
		if (globals.__DSH_TRANSPORT__ !== void 0) return null;
		const router = createTransportRouter(options);
		globals.__DSH_TRANSPORT__ = {
			fetch: router.fetch,
			createWebSocket: router.createWebSocket
		};
		if (globals.__DSH_FILE_UPLOAD__ === void 0) globals.__DSH_FILE_UPLOAD__ = { fetch: router.uploadFetch };
		globals.__DSH_MULTI_HOST_TRANSPORT__ = true;
		return router;
	}
	if (typeof window !== "undefined" && typeof document !== "undefined") installTransport();

exports.ID_KEYS = ID_KEYS;
exports.VIRTUAL_SESSION_PREFIX = VIRTUAL_SESSION_PREFIX;
exports.createTransportRouter = createTransportRouter;
exports.installTransport = installTransport;
exports.parseApiEndpoint = parseApiEndpoint;
exports.parseVirtualSessionId = parseVirtualSessionId;
exports.virtualSessionId = virtualSessionId;
return exports;
})({});