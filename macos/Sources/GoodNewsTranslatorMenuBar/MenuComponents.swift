import Observation
import SwiftUI

@MainActor
@Observable
final class MenuHoverState {
  var hoveredId: String?
}

struct MenuHairlineDivider: View {
  var body: some View {
    Divider()
      .opacity(0.65)
      .padding(.horizontal, 14)
      .padding(.vertical, 5)
  }
}

struct MenuSectionHeader: View {
  let title: String

  var body: some View {
    Text(title)
      .font(.system(size: 11, weight: .semibold))
      .foregroundStyle(.secondary)
      .padding(.horizontal, 14)
      .padding(.top, 2)
      .padding(.bottom, 3)
  }
}

struct MenuRowStyle: ButtonStyle {
  let isHovered: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(
            configuration.isPressed
              ? Color.primary.opacity(0.14)
              : isHovered
                ? Color.primary.opacity(0.08)
                : Color.clear
          )
      )
      .contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
      .padding(.horizontal, 6)
  }
}

struct MenuRowButton<Content: View>: View {
  let id: String
  @Bindable var hover: MenuHoverState
  var isDisabled = false
  let action: () -> Void
  @ViewBuilder let content: () -> Content

  var body: some View {
    Button(action: action) {
      content()
    }
    .buttonStyle(MenuRowStyle(isHovered: !isDisabled && hover.hoveredId == id))
    .disabled(isDisabled)
    .opacity(isDisabled ? 0.45 : 1.0)
    .onHover { inside in
      if inside && !isDisabled {
        hover.hoveredId = id
      } else if hover.hoveredId == id {
        hover.hoveredId = nil
      }
    }
  }
}

struct MenuActionRow: View {
  let id: String
  @Bindable var hover: MenuHoverState
  let title: String
  var systemImage: String?
  var trailingText: String?
  var trailingSymbol: String?
  var isDisabled = false
  let action: () -> Void

  var body: some View {
    MenuRowButton(id: id, hover: hover, isDisabled: isDisabled, action: action) {
      HStack(spacing: 8) {
        if let systemImage {
          Image(systemName: systemImage)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(.secondary)
            .frame(width: 16, alignment: .center)
        }
        Text(title)
          .font(.system(size: 13))
          .foregroundStyle(.primary)
        Spacer(minLength: 8)
        if let trailingText {
          Text(trailingText)
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
        } else if let trailingSymbol {
          Image(systemName: trailingSymbol)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(.tertiary)
        }
      }
    }
  }
}
