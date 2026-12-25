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
  webcrypto
} from "node:crypto";
import {
  readFileSync
} from "node:fs";
import {
  test
} from "node:test";
import vm from "node:vm";

const KEY = "8f0b1d7e5a93c4426de1f0772b8c35a9e64d1f02bb7790cc13fa5e6428d9b701";

function load(globals = {}) {
  const errors = [];
  const context = vm.createContext({
    window: {},
    crypto: webcrypto,
    TextEncoder,
    atob,
    setTimeout,
    clearTimeout,
    console: {...console, log() {}, error: (...args) => errors.push(args.join(" "))},
    ...globals,
  });
  context.document = context.window.document = {};
  for (const name of ["SecureChannel", "Protocol", "Client"]) {
    vm.runInContext(readFileSync(new URL(`../html5/js/${name}.js`, import.meta.url), "utf8"), context);
  }
  vm.runInContext("Object.assign(this, {XpraClient, XpraProtocol, XpraSecureChannel});", context);
  return {context, errors};
}

function make_client(context, settings) {
  const client = Object.create(context.XpraClient.prototype);
  Object.assign(client, {
    encryption: "AES", encryption_key: KEY, encryption_padding: null, passwords: [], host: "example.test", port: 14500,
    connected_with: [], disconnected: [],
    schedule_open_timer() {}, on_connection_progress() {},
    initialize_workers(encryption) {
      this.connected_with.push(encryption);
    },
    disconnect(reason) {
      this.disconnected.push(reason);
    },
  }, settings);
  client.connect();
  return client;
}

test("invalid encryption settings never connect", () => {
  const {context} = load();
  for (const [settings, message] of [
    [{encryption: "AES-CBC"}, /only 'AES'/],
    [{encryption: "TRUE"}, /only 'AES'/],
    [{encryption_key: "password"}, /invalid encryption key/],
    [{encryption_padding: "-1"}, /padding/],
    [{webtransport: true}, /WebTransport/],
    [{encryption_key: null}, /requires a key or a password/],
    [{encryption_key: null, password_prompt_fn: (heading, callback) => callback(null)}, /cancelled/],
  ]) {
    const client = make_client(context, settings);
    assert.equal(client.connected_with.length, 0);
    assert.equal(client.disconnected.length, 1);
    assert.match(client.disconnected[0], message);
  }
  assert.equal(make_client(context, {}).connected_with[0].key.length, 32);
  assert.deepEqual(make_client(context, {encryption: false}).connected_with, [null]);
  // no `crypto.subtle`: this is not a secure context
  const client = make_client(load({crypto: {}}).context, {});
  assert.equal(client.connected_with.length, 0);
  assert.match(client.disconnected[0], /https/);
});

// `WebSocket` which records what was sent:
class FakeWebSocket {
  constructor() {
    this.sent = [];
    this.listeners = {};
    FakeWebSocket.last = this;
  }

  addEventListener(event, callback) {
    this.listeners[event] = callback;
  }

  send(data) {
    this.sent.push(new Uint8Array(data));
  }

  close() {
    this.closed = true;
  }
}

async function open(encryption) {
  const {context, errors} = load({WebSocket: FakeWebSocket});
  const protocol = new context.XpraProtocol();
  const packets = [];
  protocol.set_packet_handler((packet) => packets.push([...packet]));
  protocol.open("ws://example.test/", encryption && {
    padding: 256,
    ...encryption,
  });
  const websocket = FakeWebSocket.last;
  websocket.listeners.open();
  await new Promise((resolve) => setTimeout(resolve, 100));
  return {protocol, packets, websocket, errors};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("the connection is only open after the handshake", async () => {
  const {protocol, packets, websocket} = await open({password: "foo"});
  assert.deepEqual(packets, []);
  assert.equal(websocket.sent.length, 1);
  assert.deepEqual([...websocket.sent[0].subarray(0, 9)], [80, 2, 0, 0, 0, 0, 0, 49, 2]);
  // nothing else is sent:
  protocol.send_packet(new Uint8Array(10));
  await settle();
  assert.equal(websocket.sent.length, 1);
});

test("without encryption, the connection is open immediately", async () => {
  const {protocol, packets, websocket} = await open(null);
  assert.deepEqual(packets, [["open"]]);
  protocol.send_packet(new Uint8Array(10));
  assert.deepEqual([...websocket.sent[0]], [80, 0x10, 0, 0, 0, 0, 0, 10, ...new Uint8Array(10)]);
  websocket.onmessage({data: Uint8Array.of(80, 2, 0, 0, 0, 0, 0, 1, 0).buffer});
  await settle();
  assert.match(packets[1][1], /encryption is not enabled/);
});

test("handshake errors close the connection without re-connecting", async () => {
  const handshake_reply = (size) => Uint8Array.of(80, 2, 0, 0, 0, 0, 0, size, ...new Uint8Array(size)).buffer;
  for (const [data, message] of [
    [Uint8Array.of(80, 0x10, 0, 0, 0, 0, 0, 1, 0).buffer, /not using encryption/],
    [Uint8Array.from(Buffer.from("connection-close")).buffer, /not using encryption/],
    [Uint8Array.of(80, 0x12, 0, 0, 0, 0, 0, 1, 0).buffer, /not using encryption/],
    [handshake_reply(47), /invalid encryption handshake message size/],
    [handshake_reply(48), /does not match|invalid public key/],
  ]) {
    const {protocol, packets, websocket, errors} = await open({key: Uint8Array.from({length: 32}, (_, i) => i)});
    websocket.onmessage({data});
    await settle();
    assert.equal(packets.length, 1);
    assert.equal(packets[0][0], "connection-close");
    assert.match(packets[0][1], message);
    assert.equal(errors.length, 1);
    assert.ok(websocket.closed);
    protocol.send([]);
    await settle();
    assert.equal(websocket.sent.length, 1);
  }
  const {packets, websocket} = await open({password: "foo"});
  websocket.listeners.close({code: 1006});
  assert.match(packets[0][1], /during the encryption handshake.*verify the password/);
  // the encryption settings are not to blame if we could not connect at all:
  const {context} = load({WebSocket: FakeWebSocket});
  const protocol = new context.XpraProtocol();
  const closed = [];
  protocol.set_packet_handler((packet) => closed.push([...packet]));
  protocol.open("ws://example.test/", {password: "foo", padding: 256});
  FakeWebSocket.last.listeners.close({code: 1006});
  clearTimeout(protocol.verify_connected_timer);
  assert.deepEqual(closed, [["close", "'Abnormal Closure' (1006)"]]);
});
