// 画 中控台.app 的图标：蓝色玻璃底，上面三张白色小组件卡片（绿色走势、橙色勾、蓝色圆环），呼应中控台的小组件面板。
// 用法：swift mac/make-icon.swift <输出的 .iconset 目录>，再用 iconutil 打成 .icns（编译脚本里做）。
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

func rgb(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}
func rounded(_ r: CGRect, _ radius: CGFloat) -> CGPath { CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil) }
func vertical(_ ctx: CGContext, _ colors: [CGColor], from top: CGFloat, to bottom: CGFloat) {
    let g = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: colors as CFArray, locations: nil)!
    ctx.drawLinearGradient(g, start: CGPoint(x: 0, y: top), end: CGPoint(x: 0, y: bottom), options: [])
}

// 1024 见方的画布（坐标原点在左下）；按 macOS 图标网格，824 见方的圆角方块居中，留出阴影的位置
func draw(_ ctx: CGContext) {
    let plate = rounded(CGRect(x: 100, y: 100, width: 824, height: 824), 185)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: rgb(0x000000, 0.3))
    ctx.addPath(plate)
    ctx.setFillColor(rgb(0x3b74f2))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.saveGState()
    ctx.addPath(plate)
    ctx.clip()
    vertical(ctx, [rgb(0x86c3ff), rgb(0x4d86f7), rgb(0x2a55d9)], from: 924, to: 100)
    vertical(ctx, [rgb(0xffffff, 0.32), rgb(0xffffff, 0)], from: 924, to: 560) // 上半截的玻璃反光
    ctx.restoreGState()

    // 三张小组件卡片
    let tall = CGRect(x: 186, y: 186, width: 304, height: 652)
    let topRight = CGRect(x: 534, y: 534, width: 304, height: 304)
    let bottomRight = CGRect(x: 534, y: 186, width: 304, height: 304)
    for card in [tall, topRight, bottomRight] {
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 18, color: rgb(0x0b2a7a, 0.28))
        ctx.addPath(rounded(card, 64))
        ctx.setFillColor(rgb(0xffffff, 0.9))
        ctx.fillPath()
        ctx.restoreGState()
    }

    // 左边高卡片：两行「字」和一条往上走的绿色曲线
    ctx.setFillColor(rgb(0x1d1d1f, 0.16))
    ctx.addPath(rounded(CGRect(x: 230, y: 752, width: 150, height: 28), 14))
    ctx.addPath(rounded(CGRect(x: 230, y: 708, width: 96, height: 28), 14))
    ctx.fillPath()
    let pts = [CGPoint(x: 226, y: 300), CGPoint(x: 284, y: 372), CGPoint(x: 338, y: 336), CGPoint(x: 396, y: 468), CGPoint(x: 450, y: 566)]
    let line = CGMutablePath()
    line.addLines(between: pts)
    ctx.saveGState()
    let area = line.mutableCopy()!
    area.addLine(to: CGPoint(x: 450, y: 226))
    area.addLine(to: CGPoint(x: 226, y: 226))
    area.closeSubpath()
    ctx.addPath(area)
    ctx.clip()
    vertical(ctx, [rgb(0x34c759, 0.38), rgb(0x34c759, 0.02)], from: 566, to: 226)
    ctx.restoreGState()
    ctx.addPath(line)
    ctx.setStrokeColor(rgb(0x34c759))
    ctx.setLineWidth(24)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.strokePath()
    ctx.setFillColor(rgb(0x34c759))
    ctx.fillEllipse(in: CGRect(x: 450 - 24, y: 566 - 24, width: 48, height: 48))

    // 右上：橙色圆里一个勾（待办）
    ctx.setFillColor(rgb(0xff9500))
    ctx.fillEllipse(in: CGRect(x: 686 - 94, y: 686 - 94, width: 188, height: 188))
    ctx.move(to: CGPoint(x: 638, y: 690))
    ctx.addLine(to: CGPoint(x: 674, y: 650))
    ctx.addLine(to: CGPoint(x: 738, y: 724))
    ctx.setStrokeColor(rgb(0xffffff))
    ctx.setLineWidth(28)
    ctx.strokePath()

    // 右下：蓝色圆环，走了四分之三（身体数据）
    let c = CGPoint(x: 686, y: 338)
    ctx.setLineWidth(32)
    ctx.setStrokeColor(rgb(0x1d1d1f, 0.12))
    ctx.addArc(center: c, radius: 84, startAngle: 0, endAngle: .pi * 2, clockwise: false)
    ctx.strokePath()
    ctx.setStrokeColor(rgb(0x007aff))
    ctx.addArc(center: c, radius: 84, startAngle: .pi / 2, endAngle: -.pi, clockwise: true)
    ctx.strokePath()
}

let sizes = [("16x16", 16), ("16x16@2x", 32), ("32x32", 32), ("32x32@2x", 64), ("128x128", 128), ("128x128@2x", 256),
             ("256x256", 256), ("256x256@2x", 512), ("512x512", 512), ("512x512@2x", 1024)]
for (name, px) in sizes {
    let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.scaleBy(x: CGFloat(px) / 1024, y: CGFloat(px) / 1024)
    draw(ctx)
    let png = NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!
    try png.write(to: out.appendingPathComponent("icon_\(name).png"))
}
