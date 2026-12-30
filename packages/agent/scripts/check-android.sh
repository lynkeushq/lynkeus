#!/usr/bin/env bash
# usage: scripts/check-android.sh <react-native version>...
# Compiles the agent's Android module (Kotlin) against each React Native release's own react-android, with the Java spec
# codegen makes, the way an app build compiles it: an API React Native changed (0.88 made `currentActivity` a function)
# fails here instead of in a customer's build. Needs a JDK 17+, an Android SDK platform (ANDROID_HOME), curl and unzip;
# downloads go to $ANDROID_CHECK_CACHE (default .android-check, git-ignored).
set -euo pipefail
[ $# -gt 0 ] || { echo "usage: $0 <react-native version>..." >&2; exit 2; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cache="${ANDROID_CHECK_CACHE:-$here/.android-check}"
kotlin=2.2.10
maven=https://repo1.maven.org/maven2
mkdir -p "$cache"

sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
platform="$(ls -d "$sdk"/platforms/android-* 2> /dev/null | sort -V | tail -1)"
[ -f "$platform/android.jar" ] || { echo "no Android SDK platform under $sdk/platforms: set ANDROID_HOME" >&2; exit 2; }

fetch() { # <url> <file>
  [ -s "$2" ] && return
  curl -sSfL --retry 3 -o "$2.part" "$1"
  mv "$2.part" "$2"
}
# The classes of an Android library, without its native libraries (react-android is 170 MB, its classes 3 MB).
classes() { # <group path> <artifact> <version> <aar suffix>
  local jar="$cache/$2-$3.jar"
  if [ ! -s "$jar" ]; then
    fetch "$maven/$1/$2/$3/$2-$3$4.aar" "$cache/$2-$3.aar"
    unzip -p "$cache/$2-$3.aar" classes.jar > "$jar.part" && mv "$jar.part" "$jar"
    rm -f "$cache/$2-$3.aar"
  fi
  echo "$jar"
}
jar() { # <group path> <artifact> <version>
  fetch "$maven/$1/$2/$3/$2-$3.jar" "$cache/$2-$3.jar"
  echo "$cache/$2-$3.jar"
}

if [ ! -x "$cache/kotlinc-$kotlin/bin/kotlinc" ]; then
  fetch "https://github.com/JetBrains/kotlin/releases/download/v$kotlin/kotlin-compiler-$kotlin.zip" "$cache/kotlinc-$kotlin.zip"
  rm -rf "$cache/kotlinc-$kotlin" && mkdir -p "$cache/kotlinc-$kotlin.tmp"
  unzip -q "$cache/kotlinc-$kotlin.zip" -d "$cache/kotlinc-$kotlin.tmp"
  mv "$cache/kotlinc-$kotlin.tmp/kotlinc" "$cache/kotlinc-$kotlin" && rm -rf "$cache/kotlinc-$kotlin.tmp" "$cache/kotlinc-$kotlin.zip"
fi

spec="$cache/spec"
rm -rf "$spec"
node "$here/scripts/android-spec.cjs" "$spec"

# `latest` is the newest stable react-android on Maven Central: a release that changes an API fails before an app does.
latest() { curl -sSfL "$maven/com/facebook/react/react-android/maven-metadata.xml" | grep -o '<version>[0-9]*\.[0-9]*\.[0-9]*</version>' | sed 's/<[^>]*>//g' | sort -V | tail -1; }

failed=0
for rn in "$@"; do
  [ "$rn" = latest ] && rn="$(latest)"
  pom="$cache/react-android-$rn.pom"
  fetch "$maven/com/facebook/react/react-android/$rn/react-android-$rn.pom" "$pom"
  version() { sed -n "/<artifactId>$1<\/artifactId>/{n;s/.*<version>\(.*\)<\/version>.*/\1/p;}" "$pom" | head -1; }
  cp="$platform/android.jar:$(classes com/facebook/react react-android "$rn" -release)"
  cp="$cp:$(classes com/facebook/fbjni fbjni "$(version fbjni)" '')"
  cp="$cp:$(jar com/facebook/yoga proguard-annotations "$(version proguard-annotations)")"
  cp="$cp:$(jar com/google/code/findbugs jsr305 "$(version jsr305)")"
  cp="$cp:$(jar com/facebook/infer/annotation infer-annotation "$(version infer-annotation)")"
  out="$cache/out-$rn"
  rm -rf "$out" && mkdir -p "$out"
  if javac -nowarn -Xlint:none -d "$out" -cp "$cp" "$spec"/java/com/lynkeus/*.java &&
    "$cache/kotlinc-$kotlin/bin/kotlinc" -nowarn -jvm-target 17 -cp "$cp:$out" -d "$out" "$here"/android/src/main/java/com/lynkeus/*.kt; then
    echo "react-native $rn: the Android module compiles"
  else
    echo "react-native $rn: the Android module does not compile" >&2
    failed=1
  fi
done
exit "$failed"
