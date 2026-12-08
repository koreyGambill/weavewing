#pragma once

#include <react/renderer/components/WeaveSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/WeaveSourceTextSpec/Props.h>
#include <react/renderer/components/WeaveSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char WeaveSourceTextRunComponentName[];

using WeaveSourceTextRunShadowNode =
    ConcreteViewShadowNode<WeaveSourceTextRunComponentName, WeaveSourceTextRunProps,
                           WeaveSourceTextRunEventEmitter, WeaveSourceTextRunState>;
} // namespace facebook::react
