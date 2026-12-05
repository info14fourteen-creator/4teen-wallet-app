Pod::Spec.new do |s|
  s.name = 'FourteenLauncherIcon'
  s.version = '1.0.0'
  s.summary = 'Home screen icon selection for 4TEEN'
  s.description = s.summary
  s.license = { :type => 'Proprietary' }
  s.author = '4TEEN'
  s.homepage = 'https://4teen.me'
  s.platform = :ios, '15.1'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
