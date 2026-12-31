// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "GoodNewsTranslatorMenuBar",
  platforms: [.macOS(.v14)],
  products: [
    .library(name: "GntMenuBarCore", targets: ["GntMenuBarCore"]),
    .executable(name: "GoodNewsTranslatorMenuBar", targets: ["GoodNewsTranslatorMenuBar"]),
  ],
  targets: [
    .target(name: "GntMenuBarCore"),
    .executableTarget(
      name: "GoodNewsTranslatorMenuBar",
      dependencies: ["GntMenuBarCore"]
    ),
    .testTarget(
      name: "GntMenuBarCoreTests",
      dependencies: ["GntMenuBarCore"]
    ),
  ]
)
