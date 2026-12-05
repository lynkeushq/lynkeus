# The app's native build fails after adding the agent

lynkeus-agent is a native module: it compiles inside the app, against the app's React Native. Read the first error, not the last line.

- Android, `:lynkeus-agent:compileDebugKotlin` failed (`LynkeusModule.kt: … expected` and the like): this React Native changed an API the agent uses. Update lynkeus-agent and lynkeus together to the newest release, then `cd android && ./gradlew clean` and build again. Each release is compiled against React Native 0.76 and the newest one; a React Native newer than the agent can still break it.
- iOS, `Unable to load contents of file list … Pods-…` or a missing `LynkeusAgent`: Pods are not installed or are stale. `cd ios && bundle exec pod install` (or `pod install`), then build again.
- React Native older than 0.76, or the New Architecture off: not supported; the agent needs both.
- Still failing on the newest agent: tell the person the first error line and the React Native version (`npx react-native --version`), to report it. A one-line local patch (patch-package) is a stopgap, never a fix to keep.
