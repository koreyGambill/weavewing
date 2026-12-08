#pragma once

#include <react/renderer/components/WeaveSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/WeaveSourceTextSpec/Props.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/core/LayoutContext.h>
#include <react/renderer/core/ShadowNode.h>
#include <react/renderer/textlayoutmanager/TextLayoutManager.h>

namespace facebook::react {

extern const char WeaveSourceTextComponentName[];

class WeaveSourceTextStateReal final {
public:
  AttributedString attributedString;
};

class WeaveSourceTextShadowNode final
    : public ConcreteViewShadowNode<WeaveSourceTextComponentName,
                                    WeaveSourceTextProps, WeaveSourceTextEventEmitter,
                                    WeaveSourceTextStateReal> {
public:
  using ConcreteViewShadowNode::ConcreteViewShadowNode;

  WeaveSourceTextShadowNode(const ShadowNode &sourceShadowNode,
                         const ShadowNodeFragment &fragment);

  static ShadowNodeTraits BaseTraits() {
    auto traits = ConcreteViewShadowNode::BaseTraits();
    traits.set(ShadowNodeTraits::Trait::LeafYogaNode);
    traits.set(ShadowNodeTraits::Trait::MeasurableYogaNode);
    return traits;
  }

  void layout(LayoutContext layoutContext) override;

  Size
  measureContent(const LayoutContext &layoutContext,
                 const LayoutConstraints &layoutConstraints) const override;

private:
  mutable AttributedString _attributedString;
};
} // namespace facebook::react
