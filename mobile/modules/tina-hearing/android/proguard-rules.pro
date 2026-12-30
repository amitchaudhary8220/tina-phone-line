# sherpa-onnx's native code finds its Kotlin config classes' fields BY NAME (JNI GetFieldID). R8 renamed them in
# the release APK and the app aborted on loading the voice detector ("JNI DETECTED ERROR: fid == null").
-keep class com.k2fsa.sherpa.onnx.** { *; }
