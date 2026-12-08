#pragma once

#include "WeaveSourceTextRunShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using WeaveSourceTextRunComponentDescriptor =
    ConcreteComponentDescriptor<WeaveSourceTextRunShadowNode>;

void WeaveSourceTextRunSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
