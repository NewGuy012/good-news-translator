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
  var isTinted = false
  var isDestructive = false

  func makeBody(configuration: Configuration) -> some View {
    let cornerRadius: CGFloat = isTinted ? 8 : 6
    let fillColor: Color = if isTinted {
      configuration.isPressed
        ? Color.accentColor.opacity(0.28)
        : isHovered
          ? Color.accentColor.opacity(0.22)
          : Color.accentColor.opacity(0.14)
    } else if isDestructive {
      configuration.isPressed
        ? Color.red.opacity(0.2)
        : isHovered
          ? Color.red.opacity(0.12)
          : Color.clear
    } else {
      configuration.isPressed
        ? Color.primary.opacity(0.14)
        : isHovered
          ? Color.primary.opacity(0.08)
          : Color.clear
    }
    configuration.label
      .padding(.horizontal, isTinted ? 10 : 8)
      .padding(.vertical, isTinted ? 7 : 5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
          .fill(fillColor)
      )
      .overlay(
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
          .strokeBorder(
            isTinted ? Color.accentColor.opacity(isHovered ? 0.42 : 0.28) : Color.clear,
            lineWidth: 0.75
          )
      )
      .contentShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
      .padding(.horizontal, isTinted ? 10 : 6)
  }
}

struct MenuRowButton<Content: View>: View {
  let id: String
  @Bindable var hover: MenuHoverState
  var isTinted = false
  var isDestructive = false
  var isDisabled = false
  let action: () -> Void
  @ViewBuilder let content: () -> Content

  var body: some View {
    Button(action: action) {
      content()
    }
    .buttonStyle(
      MenuRowStyle(
        isHovered: !isDisabled && hover.hoveredId == id,
        isTinted: isTinted,
        isDestructive: isDestructive
      )
    )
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
  var isTinted = false
  var isDestructive = false
  var isDisabled = false
  let action: () -> Void

  var body: some View {
    MenuRowButton(
      id: id,
      hover: hover,
      isTinted: isTinted,
      isDestructive: isDestructive,
      isDisabled: isDisabled,
      action: action
    ) {
      HStack(spacing: 8) {
        if let systemImage {
          Image(systemName: systemImage)
            .font(.system(size: 12, weight: isTinted || isDestructive ? .semibold : .medium))
            .foregroundStyle(
              isTinted
                ? Color.accentColor
                : isDestructive
                  ? Color.red.opacity(0.9)
                  : Color.secondary
            )
            .frame(width: 16, alignment: .center)
        }
        Text(title)
          .font(.system(size: 13, weight: isTinted || isDestructive ? .medium : .regular))
          .foregroundStyle(
            isTinted
              ? Color.accentColor
              : isDestructive
                ? Color.red.opacity(0.9)
                : Color.primary
          )
        Spacer(minLength: 8)
        if let trailingText {
          Text(trailingText)
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
        } else if let trailingSymbol {
          Image(systemName: trailingSymbol)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(isTinted ? AnyShapeStyle(Color.accentColor.opacity(0.8)) : AnyShapeStyle(.tertiary))
        }
      }
    }
  }
}
