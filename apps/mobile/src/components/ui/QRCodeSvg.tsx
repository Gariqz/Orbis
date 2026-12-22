import { QrCode } from "@t3tools/shared/qrCode";
import { memo } from "react";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

type QRCodeSvgProps = {
  readonly value: string;
  readonly size?: number;
  readonly level?: "L" | "M" | "Q" | "H";
  readonly marginSize?: number;
  readonly accessibilityLabel?: string;
  readonly foregroundColor?: string;
  readonly backgroundColor?: string;
};

const ERROR_CORRECTION_LEVELS = {
  L: QrCode.Ecc.LOW,
  M: QrCode.Ecc.MEDIUM,
  Q: QrCode.Ecc.QUARTILE,
  H: QrCode.Ecc.HIGH,
} as const;

function buildQrPathData(qrCode: ReturnType<typeof QrCode.encodeText>, marginSize: number): string {
  const commands: Array<string> = [];

  for (let y = 0; y < qrCode.size; y += 1) {
    let runStart = -1;

    for (let x = 0; x <= qrCode.size; x += 1) {
      const isDark = x < qrCode.size && qrCode.getModule(x, y);

      if (isDark) {
        if (runStart === -1) {
          runStart = x;
        }
        continue;
      }

      if (runStart === -1) {
        continue;
      }

      commands.push(
        `M${runStart + marginSize} ${y + marginSize}h${x - runStart}v1H${runStart + marginSize}z`,
      );
      runStart = -1;
    }
  }

  return commands.join("");
}

export const QRCodeSvg = memo(function QRCodeSvg({
  value,
  size = 200,
  level = "L",
  marginSize = 2,
  accessibilityLabel,
  foregroundColor = "#000000",
  backgroundColor = "#ffffff",
}: QRCodeSvgProps) {
  const qrCode = QrCode.encodeText(value, ERROR_CORRECTION_LEVELS[level]);
  const viewBoxSize = qrCode.size + marginSize * 2;
  const pathData = buildQrPathData(qrCode, marginSize);

  return (
    <View
      accessible={Boolean(accessibilityLabel)}
      accessibilityRole={accessibilityLabel ? "image" : undefined}
      accessibilityLabel={accessibilityLabel}
      style={{ width: size, height: size, backgroundColor }}
    >
      <Svg
        width={size}
        height={size}
        viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Rect width={viewBoxSize} height={viewBoxSize} fill={backgroundColor} />
        <Path d={pathData} fill={foregroundColor} />
      </Svg>
    </View>
  );
});
