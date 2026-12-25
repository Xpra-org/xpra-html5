/*
 * This file is part of Xpra.
 * Copyright (C) 2026 Antoine Martin <antoine@xpra.org>
 * Licensed under MPL 2.0, see:
 * http://www.mozilla.org/MPL/2.0/
 *
 * Run with: node --test tests/
 */

import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  webcrypto,
} from "node:crypto";
import {
  readFileSync
} from "node:fs";
import {
  test
} from "node:test";
import vm from "node:vm";

const hex = (text) => Uint8Array.from(Buffer.from(text, "hex"));
const to_hex = (data) => Buffer.from(data).toString("hex");
const bytes = (text) => Uint8Array.from(Buffer.from(text));
const sha256 = (...data) => createHash("sha256").update(Buffer.concat(data)).digest("hex");

// the private keys used by the client and the server in the test vectors:
const NOISE_KEYS = [
  "893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a",
  "bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b",
];
const CPACE_KEYS = [
  "21b4f4bd9e64ed355c3eb676a28ebedaf6d8f17bdc365995b319097153044080",
  "848b0779ff415f0af4ea14df9dd1d3c29ac41d836c7808896c4eba19c51ac40a",
];
const SESSION_ID = "7e4b4791d6a8ef019b936c79fb7f2c57";

// these were generated using the server's `secure_channel.py`, with `REKEY_MESSAGES = 3`
const TRANSCRIPTS = [
  {
    name: "a key",
    options: {key: hex("8f0b1d7e5a93c4426de1f0772b8c35a9e64d1f02bb7790cc13fa5e6428d9b701"), padding: 256},
    messages: [
      "01ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944d4679d7ee60c592a029eda74a16dba3f",
      "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843e44cddf3b04ce65d0ba012f77157558a",
    ],
    // the SHA-256 digest of all the packets sent and received:
    sent: "0a7c8fcaed45e2b12569c6b9647947f98ed867e9bc4fa20dd78cd09cc8a0f3d1",
    received: "20ef7cacda8ec2d20e2a30501f2c69bba4f609606fd10f5b80ac9e71c870dd86",
  },
  {
    name: "a key, without padding",
    options: {key: hex("8f0b1d7e5a93c4426de1f0772b8c35a9e64d1f02bb7790cc13fa5e6428d9b701"), padding: 0},
    messages: [
      "01ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944d4679d7ee60c592a029eda74a16dba3f",
      "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843e44cddf3b04ce65d0ba012f77157558a",
    ],
    // the SHA-256 digest of all the packets sent and received:
    sent: "375f483ca67e20fd94bf8a9e908afdc025103eedbc88d5b3237423c06332eb1f",
    received: "46d4496e913d64c9678a396846b6038b024655bd83ee6d2cb19d44c957083367",
  },
  {
    name: "a password",
    options: {password: "p\u00e4ssword", padding: 256},
    messages: [
      "027e4b4791d6a8ef019b936c79fb7f2c5733e6f7b2fc7f64decd2138e4348c5e6bfba895f2f2f6870846bb7f7dffd0fa68",
      "e70f27f3de7d254ec59e2fdd54b0a588f4246c0a98a1ca22d12abd5be784641e",
      "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944d61767a1f302164da7586249571a4c6c",
      "95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f1448088438975fb36a0b3ceff626bf48979802de9",
    ],
    // the SHA-256 digest of all the packets sent and received:
    sent: "0ddb496f7673aaf3518d2cbb539e6f8135dd023b91c3e53537840dcfbe667dcb",
    received: "b86ce23cbc8dc06e2e250c5e085399be08f020617270f800f51c6a512b5c16ea",
  },
];

function load(keys = []) {
  const context = vm.createContext({
    TextEncoder,
    atob,
    crypto: {
      subtle: webcrypto.subtle,
      getRandomValues: (array) => webcrypto.getRandomValues(array),
    },
  });
  const source = readFileSync(new URL("../html5/js/SecureChannel.js", import.meta.url), "utf8");
  vm.runInContext(`${source}
    Object.assign(this, {XpraCrypto, XpraCPace, XpraNoiseHandshake, XpraCipherState, XpraSecureChannel});`, context);
  if (keys.length > 0) {
    const values = [...keys];
    context.XpraCrypto.generate_key = () => import_key(values.shift());
  }
  return context;
}

async function import_key(private_key) {
  const pkcs8 = Buffer.concat([hex("302e020100300506032b656e04220420"), hex(private_key)]);
  const {x} = createPublicKey(createPrivateKey({key: pkcs8, format: "der", type: "pkcs8"})).export({format: "jwk"});
  return {
    privateKey: await webcrypto.subtle.importKey("pkcs8", pkcs8, {name: "X25519"}, false, ["deriveBits"]),
    publicKey: await webcrypto.subtle.importKey("raw", Buffer.from(x, "base64url"), {name: "X25519"}, true, []),
  };
}

// runs the handshake using the server's messages, without a server:
async function connect(context, transcript, change = (message) => message) {
  const channel = new context.XpraSecureChannel(transcript.options);
  const messages = transcript.messages.map(hex);
  const sent = [];
  await channel.handshake(
    (message) => {
      sent.push(to_hex(message));
      messages.shift();
    },
    async (size) => {
      const message = messages.shift();
      assert.equal(message.length, size);
      return change(message);
    },
  );
  return [channel, sent];
}

function client_context(transcript) {
  const context = load(transcript.options.key ? NOISE_KEYS.slice(0, 1) : [CPACE_KEYS[0], NOISE_KEYS[0]]);
  context.XpraSecureChannel.REKEY_MESSAGES = 3;
  if (transcript.options.password) {
    // only the session id has to be a known value, not the blinding factors:
    const random_bytes = context.XpraCrypto.random_bytes;
    context.XpraCrypto.random_bytes = (size) => size === 16 ? hex(SESSION_ID) : random_bytes(size);
  }
  return context;
}

function make_packets() {
  return [0, 5, 232, 233, 1000].map((size, i) => {
    const header = new Uint8Array([80, 0x10, 0, 0, 0, 0, size >> 8, size & 0xff]);
    return [header, Uint8Array.from({length: size}, (_, j) => (i + j) % 251)];
  });
}

test("Noise test vector", async () => {
  // the first message from cacophony.txt
  const {XpraCrypto, XpraNoiseHandshake} = load(NOISE_KEYS);
  const psk = hex("54686973206973206d7920417573747269616e20706572737065637469766521");
  const noise = await XpraNoiseHandshake.create(psk, hex("4a6f686e2047616c74"));
  // this is what `write_first` does, but it has no payload argument as we never send any:
  const public_key = await XpraCrypto.public_bytes(noise.key_pair);
  await noise.mix_public_key(public_key);
  const ciphertext = await noise.cipher.encrypt(noise.hash, bytes("Ludwig von Mises"));
  assert.equal(to_hex(public_key) + to_hex(ciphertext),
    "ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944" +
    "7c37a89fc17813788d30df2d59501d6066f5f8aecc3406bbd9829f2d24a531b1");
});

test("CPace test vectors", async () => {
  // from draft-irtf-cfrg-cpace-21 appendix B.1
  const {XpraCPace} = load(CPACE_KEYS.slice(0, 1));
  const args = [bytes("Password"), bytes("\x0bA_initiator\x0bB_responder"), hex(SESSION_ID)];
  assert.equal(to_hex(await XpraCPace.calculate_generator(...args)),
    "d04bf6d41f6a289632a2e929fa29bebd51092512a7829fdde7d314b62f05a73f");
  const cpace = await XpraCPace.create(...args);
  assert.equal(to_hex(cpace.public_key), "1d13c89278cdadd826f6d8d7f887701430f8380ddc17611cdd6dc989ce0c9f32");
  const remote_key = hex("248cccf6d5cdc3646f0ad593f9e6cef4e69d4945f8372e623512ecea32185623");
  assert.equal(to_hex(await cpace.derive_key(remote_key, bytes("ADa"), bytes("ADb"))),
    "6e19b875f7a561d6b3ca3dbb9ef42ac55de3e717881018204b8922b4d5e53bb2" +
    "aa82c300bea7b65d2b671da71922ddf6472301b79bc270adfa8bf413285f2263");
  for (const low_order_point of ["00".repeat(32), `01${"00".repeat(31)}`, `ec${"ff".repeat(30)}7f`]) {
    await assert.rejects(cpace.derive_key(hex(low_order_point)));
  }
});

for (const transcript of TRANSCRIPTS) {
  test(`same messages as the server's implementation using ${transcript.name}`, async () => {
    const [channel, sent] = await connect(client_context(transcript), transcript);
    assert.deepEqual(sent, transcript.messages.filter((message, index) => index % 2 === 0));
    assert.ok(channel.established);
    assert.equal(channel.key, null);
    assert.equal(channel.password, null);

    // this one is used to encrypt what the server would send:
    const [server] = await connect(client_context(transcript), transcript);
    [server.sender, server.receiver] = [server.receiver, server.sender];
    // both ends replace the keys after 3 packets, calling these at the same time must not change the order:
    const packets = make_packets();
    const to_server = await Promise.all(packets.map(([header, data]) => channel.seal(header, data)));
    assert.equal(sha256(...to_server), transcript.sent);
    const to_client = await Promise.all(packets.map(([header, data]) => server.seal(header, data)));
    assert.equal(sha256(...to_client), transcript.received);
    const received = await Promise.all(to_client.map((packet) => channel.open(packet.subarray(0, 8), packet.subarray(8))));
    assert.deepEqual(received.map((parts) => Array.from(parts, to_hex)), packets.map((parts) => Array.from(parts, to_hex)));
  });

  test(`the key or password must match using ${transcript.name}`, async () => {
    for (const message_index of transcript.messages.keys()) {
      if (message_index % 2 === 0) {
        continue;
      }
      let index = -1;
      await assert.rejects(connect(client_context(transcript), transcript, (message) => {
        index += 2;
        if (index === message_index) {
          message[message.length - 2] ^= 1;
        }
        return message;
      }), /does not match/);
    }
  });
}

test("the channel is unusable after receiving invalid data", async () => {
  const transcript = TRANSCRIPTS[0];
  const packets = make_packets();
  const invalid = {
    tampered: ([first]) => first.map((value, index) => index === 100 ? value ^ 1 : value),
    truncated: ([first]) => first.subarray(0, -1),
    "too small": ([first]) => first.subarray(0, 8 + 16),
    reordered: ([, second]) => second,
    "without encryption": () => new Uint8Array(100),
  };
  for (const [name, change] of Object.entries(invalid)) {
    const [channel] = await connect(client_context(transcript), transcript);
    const [server] = await connect(client_context(transcript), transcript);
    [server.sender, server.receiver] = [server.receiver, server.sender];
    const to_client = await Promise.all(packets.map(([header, data]) => server.seal(header, data)));
    const packet = change(to_client);
    await assert.rejects(channel.open(packet.subarray(0, 8), packet.subarray(8)), /encrypted/, name);
    // this one is valid:
    await assert.rejects(channel.open(to_client[0].subarray(0, 8), to_client[0].subarray(8)), /encrypted/, name);
  }
  // replayed:
  const [channel] = await connect(client_context(transcript), transcript);
  const [server] = await connect(client_context(transcript), transcript);
  [server.sender, server.receiver] = [server.receiver, server.sender];
  const packet = await server.seal(...packets[1]);
  await channel.open(packet.subarray(0, 8), packet.subarray(8));
  await assert.rejects(channel.open(packet.subarray(0, 8), packet.subarray(8)), /invalid encrypted data/);
});

test("nothing can be sent or received before the handshake", async () => {
  const {XpraSecureChannel} = load();
  const channel = new XpraSecureChannel({password: "foo", padding: 256});
  assert.throws(() => channel.seal(...make_packets()[0]), /not ready/);
  assert.throws(() => channel.open(...make_packets()[0]), /not ready/);
  assert.throws(() => new XpraSecureChannel({padding: 256}), /requires a key or a password/);
  // these have to wait for the handshake, and fail if it does:
  const handshake = channel.handshake(() => undefined, async () => new Uint8Array(32));
  const sealed = channel.seal(...make_packets()[0]);
  await assert.rejects(handshake, /does not match|invalid public key/);
  await assert.rejects(sealed);
});

test("new keys are used for each connection", async () => {
  const transcript = TRANSCRIPTS[2];
  const sent = new Set();
  for (let i = 0; i < 4; i++) {
    const {XpraSecureChannel} = load();
    new XpraSecureChannel(transcript.options).handshake((message) => sent.add(to_hex(message)), () => new Promise(() => undefined));
  }
  while (sent.size < 4) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test("only random keys are accepted", () => {
  const {XpraSecureChannel} = load();
  const key = "8f0b1d7e5a93c4426de1f0772b8c35a9e64d1f02bb7790cc13fa5e6428d9b701";
  for (const text of [key, key.toUpperCase(), ` ${key}\n`, Buffer.from(hex(key)).toString("base64")]) {
    assert.equal(to_hex(XpraSecureChannel.parse_key(text)), key);
  }
  for (const text of ["", "password", key.slice(1), `${key}00`, "00".repeat(32), "0123456789abcdef".repeat(4),
      Buffer.from("this is a passphrase, not a key!").toString("base64")]) {
    assert.throws(() => XpraSecureChannel.parse_key(text), /key/, text);
  }
});

test("padding option", () => {
  const {XpraSecureChannel} = load();
  assert.deepEqual([undefined, null, "", "0", "1", "4096"].map(XpraSecureChannel.parse_padding), [256, 256, 256, 0, 1, 4096]);
  for (const value of ["-1", "4097", "yes", "1.5", " 1"]) {
    assert.throws(() => XpraSecureChannel.parse_padding(value), /padding/);
  }
});

test("missing browser features are reported", async () => {
  const context = load();
  assert.equal(context.XpraSecureChannel.get_unavailable_reason(), "");
  context.XpraCrypto.generate_key = async () => {
    throw new DOMException("Unrecognized name.", "NotSupportedError");
  };
  const channel = new context.XpraSecureChannel({password: "foo", padding: 0});
  await assert.rejects(channel.handshake(), /X25519/);
  delete context.crypto.subtle;
  assert.match(context.XpraSecureChannel.get_unavailable_reason(), /https/);
});
