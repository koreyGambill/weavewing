vendor = File.join(__dir__, 'Vendor', 'tailcat')
unless File.exist?(File.join(vendor, 'VERSION'))
  raise "WeaveTailcat needs tailcat's iOS framework in #{vendor}. Expo's iOS prebuild builds it; " \
        'to build it alone, run `node scripts/build-tailcat-ios.ts` from the repository root. It needs Go and Xcode.'
end

Pod::Spec.new do |s|
  s.name = 'WeaveTailcat'
  s.version = '1.0.0'
  s.summary = 'tailcat forwards for Weavewing mobile.'
  s.description = 'Opens a loopback listener that carries connections to a tailcat address, through TailcatKit and the Go library it wraps.'
  s.author = 'T3 Tools'
  s.homepage = 'https://t3tools.com'
  s.license = { :type => 'UNLICENSED' }
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  # TailcatKit's sources compile into this module, so the app ships one Swift module for tailcat.
  s.source_files = 'ios/**/*.swift', 'Vendor/tailcat/TailcatKit/*.swift'
  s.vendored_frameworks = 'Vendor/tailcat/CTailcat.xcframework'
  # The Go runtime and its net package need these on Darwin.
  s.frameworks = 'CoreFoundation', 'Security', 'Network'
  s.libraries = 'resolv'
  s.swift_version = '6.0'
end
