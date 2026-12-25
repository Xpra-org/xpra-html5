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
  readFileSync
} from "node:fs";
import {
  test
} from "node:test";
import vm from "node:vm";

// re-connects immediately, and returns the client as it was when `connect()` was called:
function reconnect(settings) {
  const context = vm.createContext({
    window: {},
    console,
    setTimeout: (callback) => callback(),
    default_settings: {},
    jQuery: () => ({mousedown() {}, mouseup() {}, mousemove() {}}),
    AudioContext: class {},
    MediaSourceUtil: {getMediaSourceClass: () => undefined},
    Utilities: {getFirstBrowserLanguage: () => "en", isEventSupported: () => true},
    document: {
      getElementById: () => ({addEventListener() {}}),
      querySelector: () => ({addEventListener() {}}),
    },
    TEXT_HTML: "text/html",
    UTF8_STRING: "UTF8_STRING",
    TEXT_PLAIN: "text/plain",
  });
  const source = readFileSync(new URL("../html5/js/Client.js", import.meta.url), "utf8");
  vm.runInContext(`${source}\nthis.XpraClient = XpraClient;`, context);
  const client = Object.create(context.XpraClient.prototype);
  let state = null;
  Object.assign(client, {
    container: {},
    remove_windows() {},
    close_audio() {},
    cancel_all_files() {},
    clear_timers() {},
    close_protocol() {},
    emit_connection_lost() {},
    connect() {
      state = {...this};
    },
  }, settings);
  client.do_reconnect();
  return state;
}

test("the encryption settings are still used after re-connecting", () => {
  const state = reconnect({encryption: "AES", encryption_key: "secret", encryption_padding: "0"});
  assert.equal(state.encryption, "AES");
  assert.equal(state.encryption_key, "secret");
  assert.equal(state.encryption_padding, "0");
});

test("we can still prompt for a password after re-connecting", () => {
  const prompt = () => undefined;
  const state = reconnect({password_prompt_fn: prompt, keycloak_prompt_fn: prompt});
  assert.equal(state.password_prompt_fn, prompt);
  assert.equal(state.keycloak_prompt_fn, prompt);
});
