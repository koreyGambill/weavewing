#include <fbjni/fbjni.h>
#include <jni.h>

#include "weavehighlightsOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, [] { margelo::nitro::weavehighlights::registerAllNatives(); });
}
