# An empty native view, a native HTTP client

Each has an entry under `cases` in `lynkeus.config.json`; a run names the view or module when it meets one.

- `nativeViews: { "RichTextInput": "TextInput" }`: FastSim lacks this native view, a text input with something added, and draws an empty box that takes no typing. The entry has it drawn and typed into as React Native's own. `"TextInput"` is the only value.
- `nativeHttp`: the app sends requests through a native module (its own HTTP client) and not through `fetch` or XMLHttpRequest, so `app.wait: { request }`, `why` and reports miss them. The entry names the module and the fields of its answer, and `app.mock` then answers its calls too: `"nativeHttp": { "NetworkClient": { "status": "code", "body": "data", "ok": "ok", "headers": "headers" } }`. `status` and `body` are required; `ok` is a field set to whether the status is below 400, `headers` one that holds the mock's headers.
- A native module that answers nothing or a guess: the `native-values` section, `nativeMocks`.
- A view with its own drawing (a map, a video, a WebView's page) has no entry: check what is around it, mock what it reports back, or run that case on a device.
