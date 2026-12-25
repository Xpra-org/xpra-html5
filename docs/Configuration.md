The Xpra HTML5 client options are normally specified using the connect dialog form,
but all the options can also be specified as URL parameters. ie:

```
http://localhost:14500/?username=foo&keyboard_layout=fr
```

Default values can be specified in the [default-settings.txt](../html5/default-settings.txt) file.\
The browser downloads this file before connecting, so anyone who can load the client can read it:
never put credentials in it, such as a `password`, a `token` or an encryption `key`.

<details>
  <summary>Connection Options</summary>

| Parameter Name    | Purpose                                                                                                                       | Default Value           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `server`          | Hostname or IP address of the xpra server to connect to                                                                       | `*1`                    |
| `port`            | Port number of the xpra server                                                                                                | `*1`                    |
| `username`        | Authentication with the server                                                                                                |
| `password`        | Authentication with the server                                                                                                |
| `ssl`             | Enable SSL connection to the xpra server                                                                                      | `*1`                    |
| `insecure`        | Allow sending of passwords over unencrypted connections                                                                       | No                      |
| `path`            | The WebSocket path to connect to (usually not needed)                                                                         | `*1`                    |
| `display`         | The display to connect to (for proxy servers)                                                                                 |                         |
| `encryption`      | Specify `AES` to enable [encryption](#encryption)                                                                             | No, unless there is a `key` |
| `key`             | The encryption key, the `password` is used for encryption if there is no key                                                  |                         |
| `padding`         | Hides the size of small packets, by rounding it up to a multiple of this value, `0` to disable                                | `256`                   |
| `sharing`         | Allow other clients to connect to the same session                                                                            | No                      |
| `steal`           | Take over the session and disconnect any existing client(s)                                                                   | Yes                     |
| `reconnect`       | Automatically reconnect when the connection drops                                                                             | Yes                     |
| `bandwidth_limit` | Bandwidth budget in bits per second                                                                                           | `0` (no limit)          |
| `override_width`  | The desired width of client desktop, pixels                                                                                   | width of browser window |

`*1` the default values for the server host, port and SSL status will mirror that of the connection
which was used to load the HTMl5 client (as found in the browser's URL bar), and those values don't usually need to be modified.

</details>

<details>
  <summary id="encryption">Encryption</summary>

This requires Xpra 8.0 or later, with [AES encryption](https://github.com/Xpra-org/xpra/blob/master/docs/Network/AES.md)
enabled for the server's socket.\
The key must be the same as the server's: 32 random bytes, encoded in hexadecimal or base64.
Use hexadecimal in URL parameters: a `+` would have to be escaped.

Web browsers only allow this with pages loaded from `https` or `localhost`,
and `X25519` requires Chrome 133, Firefox 130 or Safari 17.

This encryption only protects the connection used by the client, not the web pages themselves:
if the pages are loaded over a network that is not trusted, use `https` for them.

</details>

<details>
  <summary>Authentication</summary>

Some browsers have security features which may remove the `password`
from the URL parameters.\
This can be worked around by:

- using a secure `https` connection.
- using Javascript to keep the password value client side in
  the browser's [`sessionStorage`](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage) area,
  just like the default connect page does.

If the authentication module used by the xpra server supports it,
authentication is done using [HMAC](https://en.wikipedia.org/wiki/HMAC) with a strong
hash function (`SHA256` or better) which means that the actual password is never sent
to the xpra server.\
By default the HTML5 client will refuse to send passwords over remote unencrypted connections.

Passwords, authentication tokens, encryption keys and challenge responses are obfuscated
in diagnostic logs by default. For development, edit `const LOG_CREDENTIALS = false`
to `true` in [Utilities.js](../html5/js/Utilities.js) to log their original values.
This switch is only available in the source; URL parameters, session storage,
`default-settings.txt` and debug flags cannot enable it.

</details>

<details>
  <summary>Features</summary>

| Parameter Name     | Purpose                                                   | Default Value                                                  |
| ------------------ | --------------------------------------------------------- | -------------------------------------------------------------- |
| `keyboard`         | Enable keyboard input                                     | Enabled unless the client does not have a mouse pointer device |
| `keyboard_layout`  | The keyboard layout the client will be using              | `us`                                                           |
| `clipboard`        | Enable clipboard sharing                                  | Yes                                                            |
| `printing`         | Enable printer forwarding                                 | Yes                                                            |
| `file_transfer`    | Enable file-transfers                                     | Yes                                                            |
| `swap_keys`        | Swap Command and Control keys                             | Yes on MacOS                                                   |
| `scroll_reverse_x` | Reverse X axis of the mouse pointer                       | No                                                             |
| `floating_menu`    | Show a floating menu                                      | Yes                                                            |
| `toolbar_position` | Default position of the toolbar (ie: `top`, `top-right`)  | `top-left`                                                     |
| `border`           | Window border: `auto` uses the server's border, `no`, or `color[,size]` (ie: `red,10`) | `auto`                                       |
| `autohide`         | Hide most of the toolbar until the pointer hovers over it | No                                                             |
| `sound`            | Forward audio from the server ("speaker output")          | Yes                                                            |
| `video`            | Allow the use of video encodings (decoded with WebCodecs) | Yes                                                            |

</details>

<details>
  <summary>Advanced Options</summary>

| Parameter Name       | Purpose                                                                   | Default Value |
| -------------------- | ------------------------------------------------------------------------- | ------------- |
| `audio_codec`        | Which audio format to use                                                 | _detected_    |
| `encoding`           | Which picture encoding to use (ie: `png`, `jpeg`, `webp`, etc)            | `auto`        |
| `remote_logging`     | Send important events to the server                                       | Yes           |
| `action`             | Connection mode (ie: `start`, `shadow`)                                   | `connect`     |
| `shadow_display`     | The display to shadow if `action=shadow`                                  |
| `submit`             | Show diagnostics when disconnecting                                       | Yes           |
| `start`              | Request the server to run this command after connecting                   |
| `exit_with_children` | If starting a new session, terminate it when the last start command exits | No            |
| `exit_with_client`   | If starting a new session, terminate it when the connection is closed     | No            |

</details>

<details>
  <summary>Apache Proxy</summary>

To use the Xpra html5 client and connect to the xpra server via an Apache web proxy, you must use [mod_proxy](https://httpd.apache.org/docs/2.4/mod/mod_proxy.html).

ie: start an xpra server listening on a TCP port, ie:

```shell
xpra start :100 --start-child=xterm --bind-tcp=0.0.0.0:14500
```

And add the following configuration to your apache web server:

```
<Location "/xpra">

  RewriteEngine on
  RewriteCond %{HTTP:UPGRADE} ^WebSocket$ [NC]
  RewriteCond %{HTTP:CONNECTION} ^Upgrade$ [NC]
  RewriteRule .* ws://localhost:14500/%{REQUEST_URI} [P]

  ProxyPass ws://localhost:14500
  ProxyPassReverse ws://localhost:14500

  ProxyPass http://localhost:14500
  ProxyPassReverse http://localhost:14500
</Location>
```

Make sure to reload the server to update the configuration.

If you are not using the default connect dialog page, you may need to override the `path` option.

</details>
