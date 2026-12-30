#!/bin/bash
# Puts k2-fsa's sherpa-onnx Android library (official release) into the local module modules/tina-hearing:
# its Kotlin classes and the arm64 native libraries (the only CPU type the APK is built for).
set -e
V=1.13.8
cd "$(dirname "$0")/.."
T=$(mktemp -d)
curl -sL -o "$T/s.aar" "https://github.com/k2-fsa/sherpa-onnx/releases/download/v$V/sherpa-onnx-$V.aar"
unzip -o -q "$T/s.aar" 'jni/arm64-v8a/*' classes.jar -d "$T/x"
mkdir -p modules/tina-hearing/android/libs modules/tina-hearing/android/src/main/jniLibs/arm64-v8a
cp "$T/x/classes.jar" "modules/tina-hearing/android/libs/sherpa-onnx-$V.jar"
cp "$T"/x/jni/arm64-v8a/*.so modules/tina-hearing/android/src/main/jniLibs/arm64-v8a/
rm -rf "$T"
echo "sherpa-onnx $V in modules/tina-hearing"
