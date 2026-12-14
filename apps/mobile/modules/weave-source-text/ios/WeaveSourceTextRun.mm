#import "WeaveSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "WeaveSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/WeaveSourceTextSpec/Props.h>
#import <react/renderer/components/WeaveSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface WeaveSourceTextRun () <RCTWeaveSourceTextRunViewProtocol>

@end

@implementation WeaveSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      WeaveSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const WeaveSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<WeaveSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<WeaveSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> WeaveSourceTextRunCls(void) {
  return WeaveSourceTextRun.class;
}

@end
