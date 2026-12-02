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

const context = vm.createContext({
  window: {},
  console,
});
const source = readFileSync(new URL("../html5/js/Client.js", import.meta.url), "utf8");
vm.runInContext(`${source}\nthis.XpraClient = XpraClient;`, context);

function fake_window(x, y, resize_counter) {
  return {
    x,
    y,
    resize_counter,
    get_internal_geometry() {
      return {
        x: this.x,
        y: this.y,
        w: 100,
        h: 100,
      };
    },
  };
}

function fake_client() {
  const client = Object.create(context.XpraClient.prototype);
  client.buttons_pressed = new Set();
  return client;
}

// objects created in another context have a different prototype:
const plain = (v) => JSON.parse(JSON.stringify(v));

test("the counter sent is the one the window position was calculated with", () => {
  const client = fake_client();
  const win = fake_window(10, 20, 3);
  const mouse = {
    x: 50,
    y: 70
  };
  const coords = [50, 70, ...client._get_window_coords(mouse, win)];
  // button events may be delayed, and the window moved in the meantime:
  win.x = 30;
  win.resize_counter = 4;
  assert.deepEqual(plain(client._get_pointer_position(coords)), [50, 70]);
  assert.deepEqual(plain(client._get_pointer_props(coords, [])), {
    "modifiers": [],
    "buttons": [],
    "window-position": [40, 50],
    "resize-counter": 3,
  });
  assert.deepEqual(plain(client._get_window_coords(mouse, win)), [20, 50, 4]);
});

test("there is always a valid counter for a window, and none without a window", () => {
  const client = fake_client();
  const coords = [1, 2, ...client._get_window_coords({
    x: 1,
    y: 2
  }, fake_window(0, 0, undefined))];
  assert.equal(client._get_pointer_props(coords, [])["resize-counter"], 0);
  assert.deepEqual(Object.keys(client._get_pointer_props([1, 2], [])), ["modifiers", "buttons"]);
});
