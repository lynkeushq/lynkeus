# A native view draws empty, or a native client's requests are not seen

Each has an entry under `cases` in `lynkeus.config.json`; a run names the view or module when it meets one.

- `nativeViews: { "RichTextInput": "TextInput" }`: FastSim lacks this native view, a text input with something added, and draws an empty box that takes no typing. The entry has it drawn and typed into as React Native's own. `"TextInput"` is the only value.
- `nativeHttp`: the app sends requests through a native module (its own HTTP client) and not through `fetch` or XMLHttpRequest, so `app.wait: { request }`, `why` and reports miss them. The entry names the module and the shape of its answer; `app.mock` then answers its calls too. The keys are in the configuration reference.
- A native module that answers nothing or a guess: the `native-values` section, `nativeMocks`.
- A view with its own drawing (a map, a video, a WebView's page) has no entry: check what is around it, mock what it reports back, or run that case on a device.
