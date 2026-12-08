#pragma once

#include "WeaveSourceTextShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using WeaveSourceTextComponentDescriptor =
    ConcreteComponentDescriptor<WeaveSourceTextShadowNode>;

void WeaveSourceTextSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
