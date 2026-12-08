#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface WeaveSourceTextManager : RCTViewManager
@end

@implementation WeaveSourceTextManager

RCT_EXPORT_MODULE(WeaveSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface WeaveSourceTextRunManager : RCTViewManager
@end

@implementation WeaveSourceTextRunManager

RCT_EXPORT_MODULE(WeaveSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
