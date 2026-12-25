/*
 * Copyright (C) 2026 Antoine Martin <antoine@xpra.org>
 *
 * Licensed under MPL 2.0
 *
 * The encrypted channel used by `Protocol.js`: this is the client side of xpra's `secure_channel.py`,
 * see https://github.com/Xpra-org/xpra/blob/master/docs/Network/AES.md
 *
 * The cryptography is provided by the browser, except for `elligator2`.
 */

const XpraCrypto = {
  concat(...arrays) {
    const result = new Uint8Array(arrays.reduce((size, array) => size + array.length, 0));
    let offset = 0;
    for (const array of arrays) {
      result.set(array, offset);
      offset += array.length;
    }
    return result;
  },

  utf8(text) {
    return new TextEncoder().encode(text);
  },

  random_bytes(size) {
    return crypto.getRandomValues(new Uint8Array(size));
  },

  async digest(algorithm, data) {
    return new Uint8Array(await crypto.subtle.digest(algorithm, data));
  },

  async hmac(key, data) {
    const hmac_key = await crypto.subtle.importKey("raw", key, {name: "HMAC", hash: "SHA-256"}, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", hmac_key, data));
  },

  generate_key() {
    return crypto.subtle.generateKey({name: "X25519"}, false, ["deriveBits"]);
  },

  async public_bytes(key_pair) {
    return new Uint8Array(await crypto.subtle.exportKey("raw", key_pair.publicKey));
  },

  async exchange(key_pair, public_bytes) {
    const public_key = await crypto.subtle.importKey("raw", public_bytes, {name: "X25519"}, true, []);
    const secret = new Uint8Array(
      await crypto.subtle.deriveBits({name: "X25519", public: public_key}, key_pair.privateKey, 256)
    );
    // browsers should have rejected the low order points that cause this:
    if (secret.every((value) => value === 0)) {
      throw new Error("invalid public key");
    }
    return secret;
  },
};


/*
 * AES-256-GCM with a counter for the nonce:
 * messages must be decrypted in the order they were encrypted
 */
class XpraCipherState {
  static MAX_NONCE = (1n << 64n) - 1n;

  static async create(key) {
    const cipher = new XpraCipherState();
    cipher.nonce = 0n;
    await cipher.set_key(key);
    return cipher;
  }

  async set_key(key) {
    this.key = await crypto.subtle.importKey("raw", key, {name: "AES-GCM"}, false, ["encrypt", "decrypt"]);
  }

  static params(nonce, additional_data) {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, nonce);
    return {name: "AES-GCM", iv, additionalData: additional_data, tagLength: 128};
  }

  next_params(additional_data) {
    if (this.nonce >= XpraCipherState.MAX_NONCE) {
      throw new Error("nonces exhausted");
    }
    return XpraCipherState.params(this.nonce++, additional_data);
  }

  async encrypt(additional_data, plaintext) {
    return new Uint8Array(await crypto.subtle.encrypt(this.next_params(additional_data), this.key, plaintext));
  }

  async decrypt(additional_data, ciphertext) {
    return new Uint8Array(await crypto.subtle.decrypt(this.next_params(additional_data), this.key, ciphertext));
  }

  async rekey() {
    // the old key cannot be recovered from the new one
    const params = XpraCipherState.params(XpraCipherState.MAX_NONCE, new Uint8Array(0));
    const data = new Uint8Array(await crypto.subtle.encrypt(params, this.key, new Uint8Array(32)));
    await this.set_key(data.slice(0, 32));
  }
}


/*
 * The initiator's side of `Noise_NNpsk0_25519_AESGCM_SHA256`, with empty payloads
 */
class XpraNoiseHandshake {
  static MESSAGE_SIZE = 48;

  static async create(psk, prologue) {
    const noise = new XpraNoiseHandshake();
    noise.key_pair = await XpraCrypto.generate_key();
    // the protocol name is exactly 32 bytes, so it is not hashed:
    noise.hash = noise.chaining_key = XpraCrypto.utf8("Noise_NNpsk0_25519_AESGCM_SHA256");
    await noise.mix_hash(prologue);
    const [chaining_key, temp_hash, key] = await noise.hkdf(psk, 3);
    noise.chaining_key = chaining_key;
    await noise.mix_hash(temp_hash);
    noise.cipher = await XpraCipherState.create(key);
    return noise;
  }

  async hkdf(key_material, count) {
    const temp_key = await XpraCrypto.hmac(this.chaining_key, key_material);
    const outputs = [];
    let output = new Uint8Array(0);
    for (let i = 1; i <= count; i++) {
      output = await XpraCrypto.hmac(temp_key, XpraCrypto.concat(output, [i]));
      outputs.push(output);
    }
    return outputs;
  }

  async mix_hash(data) {
    this.hash = await XpraCrypto.digest("SHA-256", XpraCrypto.concat(this.hash, data));
  }

  async mix_key(key_material) {
    const [chaining_key, key] = await this.hkdf(key_material, 2);
    this.chaining_key = chaining_key;
    this.cipher = await XpraCipherState.create(key);
  }

  async mix_public_key(public_key) {
    await this.mix_hash(public_key);
    await this.mix_key(public_key);
  }

  async write_first() {
    const public_key = await XpraCrypto.public_bytes(this.key_pair);
    await this.mix_public_key(public_key);
    const ciphertext = await this.cipher.encrypt(this.hash, new Uint8Array(0));
    await this.mix_hash(ciphertext);
    return XpraCrypto.concat(public_key, ciphertext);
  }

  async read_second(message) {
    const remote_key = message.slice(0, 32);
    const ciphertext = message.slice(32);
    await this.mix_public_key(remote_key);
    await this.mix_key(await XpraCrypto.exchange(this.key_pair, remote_key));
    await this.cipher.decrypt(this.hash, ciphertext);
  }

  // returns the ciphers for sending and receiving
  async split() {
    const keys = await this.hkdf(new Uint8Array(0), 2);
    return Promise.all(keys.map((key) => XpraCipherState.create(key)));
  }
}


/*
 * The initiator's side of `CPACE-X25519-SHA512`: this turns a password into a strong key,
 * see https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/
 */
class XpraCPace {
  static DOMAIN = XpraCrypto.utf8("CPace255");
  static P = (1n << 255n) - 19n;
  // curve25519 is `v ** 2 = u ** 3 + A * u ** 2 + u`
  static A = 486662n;

  static async create(password, channel_id, session_id) {
    const cpace = new XpraCPace();
    cpace.session_id = session_id;
    cpace.key_pair = await XpraCrypto.generate_key();
    const generator = await XpraCPace.calculate_generator(password, channel_id, session_id);
    cpace.public_key = await XpraCrypto.exchange(cpace.key_pair, generator);
    return cpace;
  }

  // concatenates the arguments, each one prefixed with its length in LEB128 format
  static lv_cat(...args) {
    const parts = [];
    for (const arg of args) {
      const prefix = [];
      let length = arg.length;
      while (length > 127) {
        prefix.push(length & 127 | 128);
        length >>= 7;
      }
      prefix.push(length);
      parts.push(prefix, arg);
    }
    return XpraCrypto.concat(...parts);
  }

  static from_little_endian(bytes) {
    return bytes.reduceRight((value, byte) => value << 8n | BigInt(byte), 0n);
  }

  static mod(value) {
    const result = value % XpraCPace.P;
    return result < 0n ? result + XpraCPace.P : result;
  }

  static pow(base, exponent) {
    let result = 1n;
    base = XpraCPace.mod(base);
    while (exponent > 0n) {
      if (exponent & 1n) {
        result = XpraCPace.mod(result * base);
      }
      base = XpraCPace.mod(base * base);
      exponent >>= 1n;
    }
    return result;
  }

  static random_field_element() {
    return XpraCPace.from_little_endian(XpraCrypto.random_bytes(48)) % (XpraCPace.P - 1n) + 1n;
  }

  /*
   * Maps a field element to the `u` coordinate of a point on curve25519, see RFC 9380 section 6.7.1.
   * `BigInt` is not constant-time, so the two operations that take the longest
   * are blinded with random values, and there are no branches that depend on `r`.
   */
  static elligator2(r) {
    const {P, A, mod, pow, random_field_element} = XpraCPace;
    let blind = random_field_element();
    // -A / (1 + 2 * r ** 2)
    const v = mod(-A * blind * pow((1n + 2n * r * r) * blind, P - 2n));
    // Legendre symbol: 1 if `v` is on the curve, `P - 1` if it is on its twist
    // (multiplying by a square does not change it)
    blind = random_field_element();
    const e = pow((v * v * v + A * v * v + v) * blind * blind, (P - 1n) / 2n);
    // `v` or `-v - A`
    return mod(e * v - (1n - e) * A * ((P + 1n) / 2n));
  }

  static async calculate_generator(password, channel_id, session_id) {
    const {DOMAIN, P, lv_cat} = XpraCPace;
    // the padding ensures that the first block only contains the password:
    const padding = new Uint8Array(Math.max(0, 128 - 1 - lv_cat(password).length - lv_cat(DOMAIN).length));
    const digest = await XpraCrypto.digest("SHA-512", lv_cat(DOMAIN, password, padding, channel_id, session_id));
    const r = XpraCPace.from_little_endian(digest.slice(0, 32)) & ((1n << 255n) - 1n);
    let u = XpraCPace.elligator2(r % P);
    const generator = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      generator[i] = Number(u & 255n);
      u >>= 8n;
    }
    return generator;
  }

  async derive_key(remote_key, initiator_data = [], responder_data = []) {
    const {DOMAIN, lv_cat} = XpraCPace;
    const shared_secret = await XpraCrypto.exchange(this.key_pair, remote_key);
    return XpraCrypto.digest("SHA-512", XpraCrypto.concat(
      lv_cat(XpraCrypto.concat(DOMAIN, XpraCrypto.utf8("_ISK")), this.session_id, shared_secret),
      lv_cat(this.public_key, initiator_data),
      lv_cat(remote_key, responder_data),
    ));
  }
}


/*
 * Both ends must share a key or a password.
 * There is no negotiation and no fallback: any error is fatal to the connection.
 */
class XpraSecureChannel {
  static HEADER_SIZE = 8;
  static TAG_SIZE = 16;
  static KEY_MODE = 1;
  static PASSWORD_MODE = 2;
  static FLAGS_CIPHER = 0x2;
  static DEFAULT_PAD_SIZE = 256;
  static MAX_PAD_SIZE = 4096;
  // both ends must replace the keys at the same time:
  static REKEY_MESSAGES = 2 ** 20;
  static REKEY_BYTES = 2 ** 32;

  // returns the reason why encryption cannot be used, if there is one
  static get_unavailable_reason() {
    if (typeof crypto === "undefined" || typeof crypto.subtle === "undefined") {
      return "web browsers can only use encryption with pages loaded from `https` or `localhost`";
    }
    return "";
  }

  // passwords and other weak keys are rejected: they could be found using recorded traffic
  static parse_key(text) {
    text = text.trim();
    let key = [];
    if (/^[\da-f]{64}$/i.test(text)) {
      key = text.match(/../g).map((hex) => Number.parseInt(hex, 16));
    } else {
      try {
        key = Array.from(atob(text), (character) => character.charCodeAt(0));
      } catch {
        // not base64
      }
    }
    const help = "it must be 32 random bytes, encoded as 64 hexadecimal characters or as base64";
    if (key.length !== 32) {
      throw new Error(`invalid encryption key, ${help}`);
    }
    if (new Set(key).size < 16 || key.every((value) => value >= 32 && value < 127)) {
      throw new Error(`this encryption key is not random, ${help}`);
    }
    return Uint8Array.from(key);
  }

  static parse_padding(value) {
    if (value === null || value === undefined || value === "") {
      return XpraSecureChannel.DEFAULT_PAD_SIZE;
    }
    if (!/^\d+$/.test(value) || Number(value) > XpraSecureChannel.MAX_PAD_SIZE) {
      throw new Error(`invalid encryption padding '${value}', `
        + `it must be a number between 0 and ${XpraSecureChannel.MAX_PAD_SIZE}`);
    }
    return Number(value);
  }

  constructor({key, password, padding}) {
    if (!key && !password) {
      throw new Error("encryption requires a key or a password");
    }
    this.key = key;
    this.password = password;
    this.padding = padding;
    this.mode = key ? "key" : "password";
    this.established = false;
    // `seal` and `open` have to wait for the previous call to complete:
    this.sending = null;
    this.receiving = null;
  }

  /*
   * `send` is called with each message,
   * `receive` is called with the exact size of the message it must return in a `Promise`
   */
  handshake(send, receive) {
    const handshake = this.initiate(send, receive);
    this.sending = handshake;
    this.receiving = handshake;
    return handshake;
  }

  async initiate(send, receive) {
    const {key, password} = this;
    this.key = this.password = null;
    const noise_handshake = (mode, psk) =>
      XpraNoiseHandshake.create(psk, XpraCrypto.concat(XpraCrypto.utf8("xpra-secure-channel-1"), [mode]));
    try {
      let noise;
      if (key) {
        noise = await noise_handshake(XpraSecureChannel.KEY_MODE, key);
        send(XpraCrypto.concat([XpraSecureChannel.KEY_MODE], await noise.write_first()));
      } else {
        const channel_id = XpraCPace.lv_cat(XpraCrypto.utf8("xpra-client"), XpraCrypto.utf8("xpra-server"));
        const session_id = XpraCrypto.random_bytes(16);
        const cpace = await XpraCPace.create(XpraCrypto.utf8(password), channel_id, session_id);
        send(XpraCrypto.concat([XpraSecureChannel.PASSWORD_MODE], session_id, cpace.public_key));
        const session_key = await cpace.derive_key(await receive(32));
        noise = await noise_handshake(XpraSecureChannel.PASSWORD_MODE, session_key.slice(0, 32));
        send(await noise.write_first());
      }
      await noise.read_second(await receive(XpraNoiseHandshake.MESSAGE_SIZE));
      const ciphers = await noise.split();
      [this.sender, this.receiver] = ciphers.map((cipher) => ({cipher, messages: 0, total: 0}));
    } catch (error) {
      // the errors from the browser's cryptography functions don't have useful messages:
      if (error.name === "NotSupportedError") {
        throw new Error("this web browser does not support the `X25519` encryption algorithm");
      }
      if (error.name === "OperationError") {
        throw new Error(`the encryption ${this.mode} does not match`);
      }
      throw error;
    }
    this.established = true;
  }

  static async next_cipher(direction, size) {
    if (direction.messages >= XpraSecureChannel.REKEY_MESSAGES || direction.total >= XpraSecureChannel.REKEY_BYTES) {
      await direction.cipher.rekey();
      direction.messages = direction.total = 0;
    }
    direction.messages += 1;
    direction.total += size;
    return direction.cipher;
  }

  static view(data) {
    return new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  static make_header(size) {
    const header = new Uint8Array(XpraSecureChannel.HEADER_SIZE);
    header[0] = "P".charCodeAt(0);
    header[1] = XpraSecureChannel.FLAGS_CIPHER;
    XpraSecureChannel.view(header).setUint32(4, size);
    return header;
  }

  static is_encrypted(header) {
    return header[1] === XpraSecureChannel.FLAGS_CIPHER && header[2] === 0 && header[3] === 0;
  }

  // encrypts a packet and its header, the result is ready to send
  seal(header, data) {
    if (!this.sending) {
      throw new Error("the encrypted channel is not ready");
    }
    const packet = this.sending.then(() => this.do_seal(header, data));
    this.sending = packet;
    return packet;
  }

  async do_seal(header, data) {
    let size = header.length + data.length;
    if (this.padding && size % this.padding) {
      size += this.padding - size % this.padding;
    }
    const plaintext = new Uint8Array(size);
    plaintext.set(header);
    plaintext.set(data, header.length);
    const sealed_size = size + XpraSecureChannel.TAG_SIZE;
    const outer_header = XpraSecureChannel.make_header(sealed_size);
    const cipher = await XpraSecureChannel.next_cipher(this.sender, sealed_size);
    return XpraCrypto.concat(outer_header, await cipher.encrypt(outer_header, plaintext));
  }

  // returns the header and data that were given to `seal` by the server
  open(outer_header, ciphertext) {
    if (!this.receiving) {
      throw new Error("the encrypted channel is not ready");
    }
    const packet = this.receiving.then(() => this.do_open(outer_header, ciphertext));
    // if this fails, then all the subsequent calls will also fail:
    this.receiving = packet;
    return packet;
  }

  async do_open(outer_header, ciphertext) {
    const {HEADER_SIZE, TAG_SIZE} = XpraSecureChannel;
    if (!XpraSecureChannel.is_encrypted(outer_header)) {
      throw new Error("received a packet that is not encrypted");
    }
    if (ciphertext.length < HEADER_SIZE + TAG_SIZE) {
      throw new Error(`invalid encrypted data size: ${ciphertext.length}`);
    }
    const cipher = await XpraSecureChannel.next_cipher(this.receiver, ciphertext.length);
    let plaintext;
    try {
      plaintext = await cipher.decrypt(Uint8Array.from(outer_header), ciphertext);
    } catch {
      throw new Error("invalid encrypted data");
    }
    const end = HEADER_SIZE + XpraSecureChannel.view(plaintext).getUint32(4);
    if (end > plaintext.length) {
      throw new Error("invalid packet size in encrypted data");
    }
    return [plaintext.subarray(0, HEADER_SIZE), plaintext.subarray(HEADER_SIZE, end)];
  }
}
