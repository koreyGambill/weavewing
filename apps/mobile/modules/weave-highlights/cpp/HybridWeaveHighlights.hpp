#pragma once

#include "HybridWeaveHighlightsSpec.hpp"

namespace margelo::nitro::weavehighlights {

class HybridWeaveHighlights : public HybridWeaveHighlightsSpec {
public:
  HybridWeaveHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::weavehighlights
