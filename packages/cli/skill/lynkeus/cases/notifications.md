# app.notification: a tapped push

For a screen shown only after someone taps a push. The app gets what that tap hands it, in its library's own shape.

```yaml
- app.notification: { title: "Reward", data: { action: "reward", amount: "5" } }  # app running
- app.notification: { cold: true, data: { action: "reward" } }                   # the tap launches it
```

- Keys: `data` (what the app's handler reads), `title`, `body`, `url`, `id`, `cold`.
- Libraries: @react-native-firebase/messaging, expo-notifications, @notifee/react-native, @react-native-community/push-notification-ios. Firebase gets `data` values as text, as FCM does.
- Without `cold`, any target: each library's open event fires. It fails when none listens: the app subscribes when that code runs (often after sign-in). An app in the background comes to the front first.
- `cold: true`, headless and FastSim only: the app starts again and each initial-notification call answers it once; `url` is the launch URL. Unsupported on a device: the OS opens an app from a notification only on a real tap.
- `url`: opened as the OS hands a link (Linking's `url` event).
- `os notification` does it outside a case. `os push` only shows a notification on a Simulator.
