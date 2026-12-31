import AppKit
import GntMenuBarCore

enum StatusBarIcon {
  enum VisualState: Equatable {
    case idle
    case active
    case loading
    case error
  }

  @MainActor
  static func state(for controller: LlamaServerController) -> VisualState {
    if controller.lastError != nil && !controller.isRunning {
      return .error
    }
    if controller.isLoading {
      return .loading
    }
    if controller.isReady && !controller.isSleeping {
      return .active
    }
    return .idle
  }

  @MainActor
  static func image(for state: VisualState) -> NSImage {
    let size = NSSize(width: 18, height: 18)
    let img = NSImage(size: size, flipped: false) { _ in
      drawBubbleIcon(state: state)
      return true
    }
    img.isTemplate = true
    return img
  }

  private static func drawBubbleIcon(state: VisualState) {
    let bodyRect = NSRect(x: 2.0, y: 4.5, width: 14.0, height: 10.6)
    let path = makeBubblePath(in: bodyRect)

    if state == .active {
      NSColor.black.setFill()
      path.fill()

      if let ctx = NSGraphicsContext.current?.cgContext {
        ctx.saveGState()
        ctx.setBlendMode(.clear)
        drawWaveBars(centerX: bodyRect.midX, centerY: bodyRect.midY, barWidth: 1.45, color: .black)
        ctx.restoreGState()
      }
      return
    }

    NSColor.black.setStroke()
    path.lineWidth = 1.35
    path.lineJoinStyle = .round
    path.lineCapStyle = .round
    path.stroke()

    switch state {
    case .idle:
      drawWaveBars(centerX: bodyRect.midX, centerY: bodyRect.midY, barWidth: 1.35, color: .black)
    case .loading:
      NSColor.black.setFill()
      for dx in [-3.1, 0.0, 3.1] {
        let dot = NSBezierPath(
          ovalIn: NSRect(x: bodyRect.midX + dx - 1.0, y: bodyRect.midY - 1.0, width: 2.0, height: 2.0)
        )
        dot.fill()
      }
    case .error:
      NSColor.black.setFill()
      let stem = NSBezierPath(
        roundedRect: NSRect(x: bodyRect.midX - 0.72, y: bodyRect.midY - 0.9, width: 1.44, height: 3.9),
        xRadius: 0.72,
        yRadius: 0.72
      )
      stem.fill()
      let dot = NSBezierPath(
        ovalIn: NSRect(x: bodyRect.midX - 0.8, y: bodyRect.midY - 3.0, width: 1.6, height: 1.6)
      )
      dot.fill()
    case .active:
      break
    }
  }

  private static func makeBubblePath(in r: NSRect) -> NSBezierPath {
    let radius: CGFloat = 3.5
    let path = NSBezierPath()
    // Start after bottom-left tail and trace clockwise around the rounded bubble.
    path.move(to: NSPoint(x: r.minX + 6.0, y: r.minY))
    path.line(to: NSPoint(x: r.maxX - radius, y: r.minY))
    path.appendArc(
      withCenter: NSPoint(x: r.maxX - radius, y: r.minY + radius),
      radius: radius,
      startAngle: 270,
      endAngle: 0,
      clockwise: false
    )
    path.line(to: NSPoint(x: r.maxX, y: r.maxY - radius))
    path.appendArc(
      withCenter: NSPoint(x: r.maxX - radius, y: r.maxY - radius),
      radius: radius,
      startAngle: 0,
      endAngle: 90,
      clockwise: false
    )
    path.line(to: NSPoint(x: r.minX + radius, y: r.maxY))
    path.appendArc(
      withCenter: NSPoint(x: r.minX + radius, y: r.maxY - radius),
      radius: radius,
      startAngle: 90,
      endAngle: 180,
      clockwise: false
    )
    path.line(to: NSPoint(x: r.minX, y: r.minY + radius))
    path.appendArc(
      withCenter: NSPoint(x: r.minX + radius, y: r.minY + radius),
      radius: radius,
      startAngle: 180,
      endAngle: 252,
      clockwise: false
    )
    path.line(to: NSPoint(x: r.minX + 2.1, y: r.minY - 2.2))
    path.curve(
      to: NSPoint(x: r.minX + 2.75, y: r.minY - 2.0),
      controlPoint1: NSPoint(x: r.minX + 2.0, y: r.minY - 2.65),
      controlPoint2: NSPoint(x: r.minX + 2.45, y: r.minY - 2.35)
    )
    path.line(to: NSPoint(x: r.minX + 6.0, y: r.minY))
    path.close()
    return path
  }

  private static func drawWaveBars(centerX: CGFloat, centerY: CGFloat, barWidth: CGFloat, color: NSColor) {
    color.setFill()
    let bars: [(dx: CGFloat, height: CGFloat)] = [
      (-2.95, 3.2),
      (0.0, 5.5),
      (2.95, 3.2),
    ]
    for bar in bars {
      let rect = NSRect(
        x: centerX + bar.dx - barWidth / 2,
        y: centerY - bar.height / 2,
        width: barWidth,
        height: bar.height
      )
      NSBezierPath(roundedRect: rect, xRadius: barWidth / 2, yRadius: barWidth / 2).fill()
    }
  }
}
